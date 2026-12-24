import { mockAuthenticateRequest, mockGetSession } from "./__mocks__/api-wrapper-setup";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { SAME_ORIGIN_HEADERS, okResponse } from "@/app/api/v3/lib/test-utils";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { withV3ApiWrapper } from "./api-wrapper";

describe("multipart form bodies (schemas.formData)", () => {
  const ROUTE_LIMIT = 64 * 1024;
  const URL_PATH = "http://localhost/api/internal/surveys/import/stream";

  const ZUpload = z.strictObject({ workspaceId: z.string().min(1), file: z.instanceof(File) });

  const uploadRoute = (handler: Parameters<typeof withV3ApiWrapper>[0]["handler"]) =>
    withV3ApiWrapper({ auth: "none", bodyLimitBytes: ROUTE_LIMIT, schemas: { formData: ZUpload }, handler });

  /** The bytes and `Content-Type` (with its boundary) a browser sends for `form`. */
  const encodeForm = async (form: FormData) => {
    const request = new Request(URL_PATH, { method: "POST", body: form });
    return {
      bytes: new Uint8Array(await request.arrayBuffer()),
      contentType: request.headers.get("content-type") as string,
    };
  };

  /** No Content-Length, like a chunked upload: any limit has to hold while the body streams in. */
  const streamedPost = (bytes: Uint8Array, headers: Record<string, string>) =>
    new NextRequest(URL_PATH, {
      method: "POST",
      headers: { ...SAME_ORIGIN_HEADERS, ...headers },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      duplex: "half",
    });

  const form = (fields: [string, string | File][]) => {
    const data = new FormData();
    for (const [name, value] of fields) data.append(name, value);
    return data;
  };

  const file = (content: string, name = "survey.qsf") => new File([content], name, { type: "text/plain" });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("parses a multipart body with one file and hands its fields to the handler", async () => {
    const handler = vi.fn(async ({ parsedInput }) => {
      const { formData } = parsedInput as { formData: { workspaceId: string; file: File } };
      return Response.json({
        workspaceId: formData.workspaceId,
        name: formData.file.name,
        content: await formData.file.text(),
      });
    });
    const { bytes, contentType } = await encodeForm(
      form([
        ["workspaceId", "ws_1"],
        ["file", file('{"SurveyEntry":{}}')],
      ])
    );

    // Streamed without a Content-Length: the route never asks for one (no 411).
    const response = await uploadRoute(handler)(streamedPost(bytes, { "Content-Type": contentType }), {});

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      workspaceId: "ws_1",
      name: "survey.qsf",
      content: '{"SurveyEntry":{}}',
    });
  });

  test.each([
    ["a JSON body", "application/json"],
    ["a urlencoded form", "application/x-www-form-urlencoded"],
    ["no Content-Type", null],
  ])("answers 415 for %s, saying what it takes", async (_label, contentType) => {
    const handler = vi.fn(okResponse);

    const response = await uploadRoute(handler)(
      new NextRequest(URL_PATH, {
        method: "POST",
        body: '{"workspaceId":"ws_1"}',
        headers: contentType ? { ...SAME_ORIGIN_HEADERS, "Content-Type": contentType } : SAME_ORIGIN_HEADERS,
      }),
      {}
    );

    expect(response.status).toBe(415);
    expect(response.headers.get("Content-Type")).toBe("application/problem+json");
    expect(response.headers.get("Accept-Post")).toBe("multipart/form-data");
    await expect(response.json()).resolves.toMatchObject({ code: "unsupported_media_type" });
    expect(handler).not.toHaveBeenCalled();
  });

  test.each<[string, [string, string | File][], string]>([
    ["no file", [["workspaceId", "ws_1"]], "file"],
    [
      "two file parts",
      [
        ["workspaceId", "ws_1"],
        ["file", file("a")],
        ["file", file("b")],
      ],
      "file",
    ],
    [
      "a field it does not take",
      [
        ["workspaceId", "ws_1"],
        ["file", file("a")],
        ["fileName", "other.qsf"],
      ],
      "fileName",
    ],
    [
      "a file where text belongs",
      [
        ["workspaceId", file("ws_1")],
        ["file", file("a")],
      ],
      "workspaceId",
    ],
  ])("answers 400 for %s, naming the field", async (_label, fields, name) => {
    const handler = vi.fn(okResponse);
    const { bytes, contentType } = await encodeForm(form(fields));

    const response = await uploadRoute(handler)(streamedPost(bytes, { "Content-Type": contentType }), {});

    expect(response.status).toBe(400);
    expect(response.headers.get("Content-Type")).toBe("application/problem+json");
    await expect(response.json()).resolves.toMatchObject({
      invalid_params: [expect.objectContaining({ name })],
    });
    expect(handler).not.toHaveBeenCalled();
  });

  test("answers 400 for a multipart body that does not parse", async () => {
    const handler = vi.fn(okResponse);

    const response = await uploadRoute(handler)(
      streamedPost(new TextEncoder().encode("--other\r\nnot a part\r\n"), {
        "Content-Type": "multipart/form-data; boundary=expected",
      }),
      {}
    );

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  test("refuses from Content-Length before reading, and while streaming past the limit without one", async () => {
    const handler = vi.fn(okResponse);
    const { bytes, contentType } = await encodeForm(
      form([
        ["workspaceId", "ws_1"],
        ["file", file("x".repeat(ROUTE_LIMIT))],
      ])
    );

    const declared = await uploadRoute(handler)(
      new NextRequest(URL_PATH, {
        method: "POST",
        body: "--x--",
        headers: {
          ...SAME_ORIGIN_HEADERS,
          "Content-Type": contentType,
          "Content-Length": String(ROUTE_LIMIT + 1),
        },
      }),
      {}
    );
    const streamed = await uploadRoute(handler)(streamedPost(bytes, { "Content-Type": contentType }), {});

    for (const response of [declared, streamed]) {
      expect(response.status).toBe(413);
      await expect(response.json()).resolves.toMatchObject({
        code: "payload_too_large",
        detail: `Request body must not exceed ${ROUTE_LIMIT} bytes`,
      });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  test("refuses to build a route that declares both a JSON body and a form", () => {
    expect(() =>
      withV3ApiWrapper({
        auth: "none",
        schemas: { body: z.object({}), formData: ZUpload },
        handler: () => Promise.resolve(new Response(null)),
      })
    ).toThrow(/either a body or a formData schema/);
  });
});

describe("cross-origin session writes (ENG-3380)", () => {
  const session = { user: { id: "user_1", name: "T", email: "t@example.com" }, expires: "2099-01-01" };
  const body = z.object({ a: z.string() });

  const call = (headers: Record<string, string>, method = "POST", rawBody: string | null = '{"a":"b"}') => {
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({ auth: "both", schemas: { body }, handler });
    const req = new NextRequest("http://localhost/api/v3/things", {
      method,
      headers,
      ...(rawBody === null ? {} : { body: rawBody }),
    });
    return { handler, response: wrapped(req, {}) };
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mockGetSession.mockResolvedValue(session);
    mockAuthenticateRequest.mockResolvedValue(null);
  });

  test("a session POST from a sibling site is refused with a 403 problem before the rate limit and handler", async () => {
    const { handler, response } = call({ "sec-fetch-site": "same-site", "content-type": "application/json" });
    const res = await response;

    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    expect(await res.json()).toMatchObject({ status: 403, code: "forbidden" });
    expect(handler).not.toHaveBeenCalled();
    expect(vi.mocked(applyRateLimit)).not.toHaveBeenCalled();
  });

  test("a session POST with a foreign Origin and no Sec-Fetch-Site is refused", async () => {
    const { handler, response } = call({
      origin: "https://evil.example",
      "content-type": "application/json",
    });
    expect((await response).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  test("a same-origin session POST reaches the handler, with a charset on the content type", async () => {
    const { handler, response } = call({
      "sec-fetch-site": "same-origin",
      "content-type": "application/json; charset=utf-8",
    });
    expect((await response).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test("a session POST declaring a JSON body as text/plain is refused with 415", async () => {
    const { handler, response } = call({ "sec-fetch-site": "same-origin", "content-type": "text/plain" });
    const res = await response;
    expect(res.status).toBe(415);
    expect(res.headers.get("accept-post")).toBe("application/json");
    expect(handler).not.toHaveBeenCalled();
  });

  test("a session GET is never checked", async () => {
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({ auth: "both", handler });
    const res = await wrapped(
      new NextRequest("http://localhost/api/v3/things", { headers: { "sec-fetch-site": "cross-site" } }),
      {}
    );
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test("an API-key request carries no cookie and is not checked", async () => {
    mockGetSession.mockResolvedValue(null);
    mockAuthenticateRequest.mockResolvedValue({ type: "apiKey", apiKeyId: "key_1" });
    const { handler, response } = call({
      "x-api-key": "k",
      "sec-fetch-site": "cross-site",
      origin: "https://evil.example",
      "content-type": "text/plain",
    });
    expect((await response).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

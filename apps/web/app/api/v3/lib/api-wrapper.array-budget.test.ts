import { mockLoggerWarn } from "./__mocks__/api-wrapper-setup";
import { NextRequest } from "next/server";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { SAME_ORIGIN_HEADERS, okResponse } from "@/app/api/v3/lib/test-utils";
import { DEFAULT_REQUEST_BODY_LIMIT_BYTES } from "@/app/lib/api/request-body";
import { formatZodIssues, withV3ApiWrapper } from "./api-wrapper";
import { V3_REQUEST_ARRAY_MAX_ITEMS, V3_REQUEST_MAX_DEPTH } from "./array-budget";
import { V3_INVALID_PARAMS_MAX } from "./invalid-params";

/**
 * `formatZodIssues` changed every v3 400 — an unsupported key is now named instead of the body — and
 * nothing exercised it. The one "Unsupported field" case in `api-wrapper.errors.test.ts` builds a `custom` issue through
 * `superRefine`, which never reaches the expansion, so reverting the function to Zod's base `map`
 * kept the suite green.
 *
 * Driven through a real `.strict()` parse rather than a hand-built issue: the expansion reads
 * `issue.keys`, which Zod populates and a fixture would only assert the shape of.
 */
describe("formatZodIssues — the unknown-key expansion", () => {
  const strictBody = z.object({ kept: z.string() }).strict();

  const issuesFor = (value: Record<string, unknown>) => {
    const parsed = strictBody.safeParse(value);
    if (parsed.success) throw new Error("expected the strict parse to reject");
    return formatZodIssues(parsed.error, "body");
  };

  test("names each unknown key instead of the body", () => {
    const params = issuesFor({ kept: "x", extra: 1, alsoExtra: 2 });

    expect(params).toEqual([
      { name: "extra", reason: "Unsupported field 'extra'", code: "unsupported_field" },
      { name: "alsoExtra", reason: "Unsupported field 'alsoExtra'", code: "unsupported_field" },
    ]);
  });

  test("stops at 20 keys and says how many it did not list", () => {
    const value: Record<string, unknown> = { kept: "x" };
    for (let i = 0; i < 25; i += 1) value[`extra${i}`] = i;

    const params = issuesFor(value);

    // 20 named, plus one summary — the list is caller-controlled and reaches both the body and the log.
    expect(params).toHaveLength(21);
    expect(params.at(-1)).toEqual({
      name: "body",
      reason: "5 further unsupported fields were not listed",
      code: "unsupported_field",
    });
  });

  test("a nested object's keys are reported under their path", () => {
    const nested = z.object({ meta: z.object({ kept: z.string() }).strict() }).strict();
    const parsed = nested.safeParse({ meta: { kept: "x", extra: 1 } });
    if (parsed.success) throw new Error("expected the strict parse to reject");

    expect(formatZodIssues(parsed.error, "body")).toEqual([
      { name: "meta.extra", reason: "Unsupported field 'extra'", code: "unsupported_field" },
    ]);
  });

  test("an issue carrying no key list still produces a param", () => {
    // The fallback exists so an empty list cannot leave a 400 with no `invalid_params` at all.
    const params = formatZodIssues(
      { issues: [{ code: "unrecognized_keys", path: [], message: "Unrecognized key" }] } as never,
      "body"
    );

    expect(params).toEqual([{ name: "body", reason: "Unrecognized key", code: "unsupported_field" }]);
  });

  test("lists at most 50 problems and counts the rest (ENG-3384)", () => {
    // One Zod issue per bad element: the shape a junk array produces once it is under the array cap.
    const parsed = z
      .array(z.number())
      .safeParse(Array.from({ length: V3_INVALID_PARAMS_MAX + 10 }, () => "x"));
    if (parsed.success) throw new Error("expected the parse to reject");

    const params = formatZodIssues(parsed.error, "body");

    // The limit counts the summary: 49 problems listed, the 50th entry counts the other eleven.
    expect(params).toHaveLength(V3_INVALID_PARAMS_MAX);
    expect(params[0]).toMatchObject({ name: "0" });
    expect(params.at(-1)).toEqual({
      name: "body",
      reason: "11 further problems with this request were not reported; fix the ones above and retry",
    });
  });
});

describe("request array budget (ENG-3384)", () => {
  test("refuses an oversized array with one invalid_param before the body schema runs", async () => {
    let schemaRan = false;
    const handler = vi.fn(okResponse);
    const wrapped = withV3ApiWrapper({
      auth: "none",
      schemas: {
        body: z.unknown().superRefine(() => {
          schemaRan = true;
        }),
      },
      handler,
    });

    const response = await wrapped(
      new NextRequest("http://localhost/api/v3/surveys", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json", "x-request-id": "req-budget" },
        body: JSON.stringify({
          blocks: [{ elements: Array.from({ length: V3_REQUEST_ARRAY_MAX_ITEMS + 1 }, () => 0) }],
        }),
      }),
      {}
    );

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    expect(schemaRan).toBe(false);
    await expect(response.json()).resolves.toMatchObject({
      requestId: "req-budget",
      invalid_params: [
        {
          name: "blocks.0.elements",
          reason: `Too big: expected array to have <=${V3_REQUEST_ARRAY_MAX_ITEMS} items`,
        },
      ],
    });
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        invalidParamCount: 1,
        invalidParamNames: ["blocks.0.elements"],
      }),
      "V3 API request validation failed"
    );
  });

  test("refuses a body nested past the cap before JSON.parse builds it", async () => {
    // Parsing is what a hostile body costs (15.5 MiB of `[[[…]]]` is ~470 MB parsed), so the budget
    // has to hold on the raw text.
    const deep = `{"a":${"[".repeat(V3_REQUEST_MAX_DEPTH)}0${"]".repeat(V3_REQUEST_MAX_DEPTH)}}`;
    const parse = vi.spyOn(JSON, "parse");
    const handler = vi.fn(okResponse);

    const response = await withV3ApiWrapper({ auth: "none", schemas: { body: z.unknown() }, handler })(
      new NextRequest("http://localhost/api/v3/surveys", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: deep,
      }),
      {}
    );
    const parsedTheBody = parse.mock.calls.some(([text]) => text === deep);
    parse.mockRestore();

    expect(response.status).toBe(400);
    expect(parsedTheBody).toBe(false);
    expect(handler).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      invalid_params: [
        {
          name: "a.0.0.0.0.0.0.0.0.0.…",
          reason: `Too deep: expected the request to nest <=${V3_REQUEST_MAX_DEPTH} levels`,
        },
      ],
    });
  });

  // The workflows routes declare no body schema and hand `req` to a handler that reads it itself, so
  // the wrapper checks a clone and leaves the handler's stream intact.
  describe("a route without a body schema", () => {
    test("still refuses an oversized array before the handler reads the body", async () => {
      const handler = vi.fn(okResponse);

      const response = await withV3ApiWrapper({ auth: "none", handler })(
        new NextRequest("http://localhost/api/v3/workflows", {
          method: "POST",
          headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
          body: JSON.stringify({
            definition: { nodes: Array.from({ length: V3_REQUEST_ARRAY_MAX_ITEMS + 1 }, () => 0) },
          }),
        }),
        {}
      );

      expect(response.status).toBe(400);
      expect(handler).not.toHaveBeenCalled();
      await expect(response.json()).resolves.toMatchObject({
        invalid_params: [expect.objectContaining({ name: "definition.nodes" })],
      });
    });

    test("answers 413 to a body without content-length that exceeds the limit", async () => {
      const handler = vi.fn(okResponse);
      const oversized = new TextEncoder().encode(`{"a":"${"x".repeat(DEFAULT_REQUEST_BODY_LIMIT_BYTES)}"}`);

      const response = await withV3ApiWrapper({ auth: "none", handler })(
        new NextRequest("http://localhost/api/v3/workflows", {
          method: "POST",
          headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(oversized);
              controller.close();
            },
          }),
          duplex: "half",
        }),
        {}
      );

      expect(response.status).toBe(413);
      expect(handler).not.toHaveBeenCalled();
    });

    // ENG-6948: the preflight reads a clone, and cancelling one branch of a tee'd body never settles
    // while the other branch is open and the source still is. A hang must fail here, not stall the suite.
    // The header row sends too few bytes to cross the limit, so only the declared length can refuse it.
    const ROUTE_LIMIT = 4096;
    test.each([
      { limitSeenIn: "the bytes read", contentLength: {}, sent: `{"a":"${"x".repeat(ROUTE_LIMIT)}` },
      {
        limitSeenIn: "the Content-Length header",
        contentLength: { "Content-Length": String(ROUTE_LIMIT + 1) },
        sent: `{"a":"`,
      },
    ])(
      "answers 413 to an over-limit body whose source never closes, and releases the source ($limitSeenIn)",
      async ({ contentLength, sent }) => {
        const handler = vi.fn(okResponse);
        let sourceCancelled = false;
        // The source's shutdown stays pending until the test ends, so a 413 that waited on it never comes.
        let finishSourceShutdown = (): void => undefined;
        const sourceShutdown = new Promise<void>((resolve) => {
          finishSourceShutdown = resolve;
        });
        const request = new NextRequest("http://localhost/api/v3/workflows", {
          method: "POST",
          // The browser's same-origin header, so the refusal under test is the body limit, not the origin check.
          headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json", ...contentLength },
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(sent));
            },
            cancel() {
              sourceCancelled = true;
              return sourceShutdown;
            },
          }),
          duplex: "half",
        } as ConstructorParameters<typeof NextRequest>[1]);

        try {
          const response = await withV3ApiWrapper({ auth: "none", bodyLimitBytes: ROUTE_LIMIT, handler })(
            request,
            {}
          );

          expect(response.status).toBe(413);
          expect(handler).not.toHaveBeenCalled();
          await expect(response.json()).resolves.toMatchObject({
            code: "payload_too_large",
            detail: `Request body must not exceed ${ROUTE_LIMIT} bytes`,
          });
          await vi.waitFor(() => expect(sourceCancelled).toBe(true));
        } finally {
          finishSourceShutdown();
        }
      },
      2000
    );

    test("hands an acceptable body to the handler unread", async () => {
      const handler = vi.fn(async ({ req }: { req: NextRequest }) => Response.json(await req.json()));

      const response = await withV3ApiWrapper({ auth: "none", handler })(
        new NextRequest("http://localhost/api/v3/workflows", {
          method: "POST",
          headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Nudge", definition: { nodes: [{ id: "n1" }] } }),
        }),
        {}
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        name: "Nudge",
        definition: { nodes: [{ id: "n1" }] },
      });
    });

    test("leaves a body that is not JSON to the handler", async () => {
      const handler = vi.fn(async ({ req }: { req: NextRequest }) => new Response(await req.text()));

      const response = await withV3ApiWrapper({ auth: "none", handler })(
        new NextRequest("http://localhost/api/v3/workflows", {
          method: "POST",
          headers: SAME_ORIGIN_HEADERS,
          body: "not json",
        }),
        {}
      );

      expect(handler).toHaveBeenCalledTimes(1);
      await expect(response.text()).resolves.toBe("not json");
    });
  });
});

describe("per-route array budget (arrayBudget)", () => {
  const ROUTE_BUDGET = { maxItems: 5000, maxTotalElements: 6000 };
  const post = (body: unknown) =>
    new NextRequest("http://localhost/api/internal/contacts/imports", {
      method: "POST",
      headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const zeros = (length: number) => Array.from({ length }, () => 0);
  const echo = vi.fn(okResponse);
  const withBudget = (schemas?: { body: z.ZodType }) =>
    withV3ApiWrapper({ auth: "none", schemas, arrayBudget: ROUTE_BUDGET, handler: echo });

  test("lets an array up to the route's own cap through, and names that cap past it", async () => {
    const route = withBudget({ body: z.unknown() });

    const accepted = await route(post({ records: zeros(ROUTE_BUDGET.maxItems) }), {});
    const refused = await route(post({ records: zeros(ROUTE_BUDGET.maxItems + 1) }), {});

    expect(accepted.status).toBe(200);
    expect(refused.status).toBe(400);
    await expect(refused.json()).resolves.toMatchObject({
      invalid_params: [
        { name: "records", reason: `Too big: expected array to have <=${ROUTE_BUDGET.maxItems} items` },
      ],
    });
  });

  test("holds the whole body to the route's own element total", async () => {
    const route = withBudget({ body: z.unknown() });
    const half = ROUTE_BUDGET.maxTotalElements / 2;

    const accepted = await route(post({ a: zeros(half), b: zeros(half) }), {});
    const refused = await route(post({ a: zeros(half), b: zeros(half + 1) }), {});

    expect(accepted.status).toBe(200);
    expect(refused.status).toBe(400);
    await expect(refused.json()).resolves.toMatchObject({
      invalid_params: [
        {
          name: "b",
          reason: `Too big: expected the request to carry <=${ROUTE_BUDGET.maxTotalElements} array elements in total`,
        },
      ],
    });
  });

  test("applies to that route only: one without it keeps the default budget", async () => {
    const body = { records: zeros(V3_REQUEST_ARRAY_MAX_ITEMS + 1) };
    const defaultRoute = withV3ApiWrapper({ auth: "none", schemas: { body: z.unknown() }, handler: echo });

    expect((await withBudget({ body: z.unknown() })(post(body), {})).status).toBe(200);
    const refused = await defaultRoute(post(body), {});
    expect(refused.status).toBe(400);
    await expect(refused.json()).resolves.toMatchObject({
      invalid_params: [
        { name: "records", reason: `Too big: expected array to have <=${V3_REQUEST_ARRAY_MAX_ITEMS} items` },
      ],
    });
  });

  test("covers a route without a body schema too", async () => {
    const route = withBudget();

    expect((await route(post({ records: zeros(ROUTE_BUDGET.maxItems) }), {})).status).toBe(200);
    expect((await route(post({ records: zeros(ROUTE_BUDGET.maxItems + 1) }), {})).status).toBe(400);
  });

  test("never lifts the depth cap", async () => {
    const deep = `{"a":${"[".repeat(V3_REQUEST_MAX_DEPTH)}0${"]".repeat(V3_REQUEST_MAX_DEPTH)}}`;

    const response = await withBudget({ body: z.unknown() })(
      new NextRequest("http://localhost/api/internal/contacts/imports", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: deep,
      }),
      {}
    );

    expect(response.status).toBe(400);
  });

  test.each([
    { maxItems: 0, maxTotalElements: 10 },
    { maxItems: 10, maxTotalElements: -1 },
    { maxItems: 1.5, maxTotalElements: 10 },
    { maxItems: 10, maxTotalElements: Number.POSITIVE_INFINITY },
  ])("refuses to build a route with arrayBudget %o", (arrayBudget) => {
    expect(() =>
      withV3ApiWrapper({ auth: "none", arrayBudget, handler: () => Promise.resolve(new Response(null)) })
    ).toThrow(/arrayBudget\.\w+ must be a positive integer/);
  });
});

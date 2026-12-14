import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS, countingPost } from "@/app/api/v3/lib/test-utils";
import { ConcurrencyLimiter } from "@/app/lib/api/concurrency-limiter";
import { DEFAULT_REQUEST_BODY_LIMIT_BYTES, requestBodyReadDeadlineMs } from "@/app/lib/api/request-body";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { withV3ApiWrapper } from "./api-wrapper";

// The slot is taken before the body is read (ENG-8055), and held under a read deadline. The rest of the
// per-route concurrency behaviour is in `api-wrapper.test.ts`.

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));

vi.mock("@/modules/auth/lib/session", () => ({ getSession: mockGetSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: vi.fn().mockImplementation(async () => undefined),
}));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn(() => ({ status: "failure" })),
}));
vi.mock("@/app/lib/api/api-error-reporter", () => ({ reportApiError: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn() })) },
}));

const URL_PATH = "http://localhost/api/internal/surveys/import/stream";
const JSON_TYPE = "application/json";
const sessionUser = { user: { id: "user_1" }, expires: "2099-01-01" };

const json = (body: string, gate?: Promise<void>) =>
  countingPost(URL_PATH, body, { contentType: JSON_TYPE, gate });

const limitedRoute = (
  limiter: ConcurrencyLimiter,
  handler: Parameters<typeof withV3ApiWrapper>[0]["handler"]
) =>
  withV3ApiWrapper({
    auth: "session",
    schemas: { body: z.object({ a: z.string() }) },
    concurrency: { limiter, retryAfterSeconds: 7 },
    handler,
  });

const ok = async () => Response.json({ ok: true });

beforeEach(() => {
  vi.resetAllMocks();
  mockGetSession.mockResolvedValue(sessionUser);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the concurrency slot is taken before the body is read", () => {
  test("a full route answers 503 capacity_reached with Retry-After, whatever the body", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const held = limiter.tryAcquire("someone_else");
    const handler = vi.fn(ok);
    const malformed = json("not json");
    const valid = json('{"a":"x"}');

    const malformedResponse = await limitedRoute(limiter, handler)(malformed.request, {});
    const response = await limitedRoute(limiter, handler)(valid.request, {});

    expect(malformedResponse.status).toBe(503);
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("7");
    await expect(response.json()).resolves.toMatchObject({ code: "capacity_reached", status: 503 });
    expect(malformed.pulls()).toBe(0);
    expect(valid.pulls()).toBe(0);
    expect(handler).not.toHaveBeenCalled();
    if (held.ok) held.release();
  });

  test("a caller at its share answers 429 concurrency_limit_reached, while another caller still gets in", async () => {
    const limiter = new ConcurrencyLimiter(3, { maxPerKey: 1 });
    const mine = limiter.tryAcquire("user_1");
    const handler = vi.fn(ok);
    const upload = json('{"a":"x"}');

    const response = await limitedRoute(limiter, handler)(upload.request, {});

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("7");
    await expect(response.json()).resolves.toMatchObject({ code: "concurrency_limit_reached" });
    expect(upload.pulls()).toBe(0);
    expect(handler).not.toHaveBeenCalled();
    expect(limiter.tryAcquire("user_2").ok).toBe(true);
    if (mine.ok) mine.release();
  });

  test("a rate-limited caller is refused for its rate limit, unread, and takes no slot", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const held = limiter.tryAcquire("someone_else");
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("slow down", 60));
    const upload = json('{"a":"x"}');

    const response = await limitedRoute(limiter, ok)(upload.request, {});

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({ code: "too_many_requests" });
    expect(upload.pulls()).toBe(0);
    expect(limiter.inFlight).toBe(1);
    if (held.ok) held.release();
  });

  test("an upload still arriving holds the slot, so a second one is refused unread; the slot frees when it ends", async () => {
    const limiter = new ConcurrencyLimiter(3, { maxPerKey: 1 });
    let bodyArrives: () => void = () => undefined;
    const arrival = new Promise<void>((resolve) => {
      bodyArrives = resolve;
    });
    const handler = vi.fn(ok);
    const route = limitedRoute(limiter, handler);
    const slow = json('{"a":"x"}', arrival);

    const first = route(slow.request, {});
    await vi.waitFor(() => expect(slow.pulls()).toBe(1));
    expect(limiter.inFlight).toBe(1);

    const second = json('{"a":"x"}');
    const refused = await route(second.request, {});
    expect(refused.status).toBe(429);
    expect(second.pulls()).toBe(0);

    bodyArrives();
    const response = await first;
    await response.text();

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(limiter.inFlight).toBe(0);
  });

  test.each([
    ["is not valid JSON", "not json", 400],
    ["is over the route's limit", `{"a":"${"x".repeat(DEFAULT_REQUEST_BODY_LIMIT_BYTES)}"}`, 413],
  ])("the slot is freed when the body %s", async (_label, body, status) => {
    const limiter = new ConcurrencyLimiter(1);
    const handler = vi.fn(ok);

    const response = await limitedRoute(limiter, handler)(json(body).request, {});

    expect(response.status).toBe(status);
    expect(handler).not.toHaveBeenCalled();
    expect(limiter.inFlight).toBe(0);
  });

  test("a request the limit does not apply to has its body read, and is never refused for a slot", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const held = limiter.tryAcquire("someone_else");
    const handler = vi.fn(async ({ parsedInput }: { parsedInput: { body: { a: string } } }) =>
      Response.json({ a: parsedInput.body.a })
    );
    const route = withV3ApiWrapper({
      auth: "session",
      schemas: { body: z.object({ a: z.string() }) },
      concurrency: { limiter, retryAfterSeconds: 7, appliesTo: () => false },
      handler,
    });
    const upload = json('{"a":"x"}');

    const response = await route(upload.request, {});

    expect(response.status).toBe(200);
    expect(upload.pulls()).toBeGreaterThan(0);
    expect(handler).toHaveBeenCalledTimes(1);
    if (held.ok) held.release();
  });
});

describe("a body that does not arrive in time", () => {
  /** The deadline's own 400, which a malformed body's 400 must not be mistaken for. */
  const DEADLINE_PROBLEM = {
    invalid_params: [
      {
        name: "body",
        reason: `The request body was not received within ${Math.ceil(requestBodyReadDeadlineMs(DEFAULT_REQUEST_BODY_LIMIT_BYTES) / 1000)} seconds`,
      },
    ],
  };

  /** What `AbortSignal.timeout` hands the wrapper, so a test decides when the deadline passes. */
  const controlDeadline = () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    return { expire: () => deadline.abort(), timeout };
  };

  const stalled = new Promise<void>(() => undefined);

  test("is refused with a 400 that names the limit, and frees the slot", async () => {
    const { expire, timeout } = controlDeadline();
    const limiter = new ConcurrencyLimiter(1);
    const handler = vi.fn(ok);
    const upload = json('{"a":"x"}', stalled);

    const pending = limitedRoute(limiter, handler)(upload.request, {});
    await vi.waitFor(() => expect(upload.pulls()).toBe(1));
    expect(limiter.inFlight).toBe(1);
    expire();
    const response = await pending;

    expect(timeout).toHaveBeenCalledWith(requestBodyReadDeadlineMs(DEFAULT_REQUEST_BODY_LIMIT_BYTES));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject(DEADLINE_PROBLEM);
    expect(handler).not.toHaveBeenCalled();
    expect(limiter.inFlight).toBe(0);
  });

  test("is refused the same way for a multipart upload", async () => {
    const { expire } = controlDeadline();
    const limiter = new ConcurrencyLimiter(1);
    const handler = vi.fn(ok);
    const route = withV3ApiWrapper({
      auth: "session",
      schemas: { formData: z.object({ file: z.instanceof(File) }) },
      concurrency: { limiter, retryAfterSeconds: 7 },
      handler,
    });
    const upload = countingPost(URL_PATH, "--b\r\n", {
      contentType: "multipart/form-data; boundary=b",
      gate: stalled,
    });

    const pending = route(upload.request, {});
    await vi.waitFor(() => expect(upload.pulls()).toBe(1));
    expire();
    const response = await pending;

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject(DEADLINE_PROBLEM);
    expect(handler).not.toHaveBeenCalled();
    expect(limiter.inFlight).toBe(0);
  });

  test("is refused the same way on a route that declares no body schema, and the body is cancelled", async () => {
    const { expire } = controlDeadline();
    const limiter = new ConcurrencyLimiter(1);
    const handler = vi.fn(ok);
    const route = withV3ApiWrapper({
      auth: "session",
      concurrency: { limiter, retryAfterSeconds: 7 },
      handler,
    });
    const upload = json('{"a":"x"}', stalled);

    const pending = route(upload.request, {});
    await vi.waitFor(() => expect(upload.pulls()).toBe(1));
    expire();
    const response = await pending;

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    expect(upload.cancelled()).toBe(true);
    expect(limiter.inFlight).toBe(0);
  });

  test("gives a route with a larger body limit a longer deadline, and names it", async () => {
    const { expire, timeout } = controlDeadline();
    const limiter = new ConcurrencyLimiter(1);
    const bodyLimitBytes = 15.5 * 1024 * 1024;
    const route = withV3ApiWrapper({
      auth: "session",
      schemas: { body: z.object({ a: z.string() }) },
      bodyLimitBytes,
      concurrency: { limiter, retryAfterSeconds: 7 },
      handler: ok,
    });
    const upload = json('{"a":"x"}', stalled);

    const pending = route(upload.request, {});
    await vi.waitFor(() => expect(upload.pulls()).toBe(1));
    expire();
    const response = await pending;

    const deadlineMs = requestBodyReadDeadlineMs(bodyLimitBytes);
    expect(deadlineMs).toBeGreaterThan(requestBodyReadDeadlineMs(DEFAULT_REQUEST_BODY_LIMIT_BYTES));
    expect(timeout).toHaveBeenCalledWith(deadlineMs);
    await expect(response.json()).resolves.toMatchObject({
      invalid_params: [
        {
          name: "body",
          reason: `The request body was not received within ${Math.ceil(deadlineMs / 1000)} seconds`,
        },
      ],
    });
  });

  test("is not timed on a route that holds no slot", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const route = withV3ApiWrapper({
      auth: "session",
      schemas: { body: z.object({ a: z.string() }) },
      handler: ok,
    });

    const response = await route(
      new NextRequest(URL_PATH, {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": JSON_TYPE },
        body: '{"a":"x"}',
      }),
      {}
    );

    expect(response.status).toBe(200);
    expect(timeout).not.toHaveBeenCalledWith(requestBodyReadDeadlineMs(DEFAULT_REQUEST_BODY_LIMIT_BYTES));
  });
});

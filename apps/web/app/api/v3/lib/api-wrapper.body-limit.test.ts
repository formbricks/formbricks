import { mockGetSession } from "./__mocks__/api-wrapper-setup";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS, okResponse } from "@/app/api/v3/lib/test-utils";
import { ConcurrencyLimiter } from "@/app/lib/api/concurrency-limiter";
import { DEFAULT_REQUEST_BODY_LIMIT_BYTES } from "@/app/lib/api/request-body";
import { withV3ApiWrapper } from "./api-wrapper";

describe("per-route body limit (bodyLimitBytes)", () => {
  const ROUTE_LIMIT = DEFAULT_REQUEST_BODY_LIMIT_BYTES * 2;

  /** A JSON body of exactly `bytes` bytes, as `{"a":"xxx…"}`. */
  const jsonBodyOfSize = (bytes: number) => `{"a":"${"x".repeat(bytes - 8)}"}`;

  /** No Content-Length: the limit has to be enforced while reading, not from the header. */
  const streamedPost = (body: string) =>
    new NextRequest("http://localhost/api/internal/surveys/import/stream", {
      method: "POST",
      headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(body));
          controller.close();
        },
      }),
      duplex: "half",
    });

  const declaredBodyRoute = (handler: Parameters<typeof withV3ApiWrapper>[0]["handler"], limit?: number) =>
    withV3ApiWrapper({
      auth: "none",
      schemas: { body: z.object({ a: z.string() }) },
      ...(limit === undefined ? {} : { bodyLimitBytes: limit }),
      handler,
    });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("a route without bodyLimitBytes still caps a streamed body at the 2 MB default", async () => {
    const handler = vi.fn(okResponse);

    const response = await declaredBodyRoute(handler)(
      streamedPost(jsonBodyOfSize(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1)),
      {}
    );

    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  test("accepts a body above the default when the route allows it", async () => {
    const handler = vi.fn(({ parsedInput }) =>
      Promise.resolve(Response.json({ length: parsedInput.body.a.length }))
    );
    const body = jsonBodyOfSize(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1024);

    const response = await declaredBodyRoute(handler, ROUTE_LIMIT)(streamedPost(body), {});

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ length: body.length - 8 });
  });

  test("refuses a streamed body one byte over the route's limit, naming that limit", async () => {
    const handler = vi.fn(okResponse);

    const response = await declaredBodyRoute(handler, ROUTE_LIMIT)(
      streamedPost(jsonBodyOfSize(ROUTE_LIMIT + 1)),
      {}
    );

    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      code: "payload_too_large",
      detail: `Request body must not exceed ${ROUTE_LIMIT} bytes`,
    });
  });

  test("refuses from the Content-Length header before reading the body", async () => {
    const handler = vi.fn(okResponse);

    const response = await declaredBodyRoute(handler, ROUTE_LIMIT)(
      new NextRequest("http://localhost/api/internal/surveys/import/stream", {
        method: "POST",
        body: "{}",
        headers: {
          ...SAME_ORIGIN_HEADERS,
          "Content-Type": "application/json",
          "Content-Length": String(ROUTE_LIMIT + 1),
        },
      }),
      {}
    );

    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  test("applies to a route without a body schema too", async () => {
    const handler = vi.fn(async ({ req }: { req: Request }) =>
      Response.json({ size: (await req.text()).length })
    );
    const body = jsonBodyOfSize(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1024);
    const route = withV3ApiWrapper({ auth: "none", bodyLimitBytes: ROUTE_LIMIT, handler });

    const accepted = await route(streamedPost(body), {});
    const refused = await route(streamedPost(jsonBodyOfSize(ROUTE_LIMIT + 1)), {});

    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toEqual({ size: body.length });
    expect(refused.status).toBe(413);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses to build a route with bodyLimitBytes %s",
    (bodyLimitBytes) => {
      expect(() =>
        withV3ApiWrapper({ auth: "none", bodyLimitBytes, handler: () => Promise.resolve(new Response(null)) })
      ).toThrow(/bodyLimitBytes must be a positive integer/);
    }
  );
});

describe("per-route concurrency limit", () => {
  const sessionUser = { user: { id: "user_1" }, expires: "2099-01-01" };

  const postJson = (body: string) =>
    new NextRequest("http://localhost/api/internal/surveys/import/stream", {
      method: "POST",
      headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
      body,
    });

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

  beforeEach(() => {
    vi.resetAllMocks();
    mockGetSession.mockResolvedValue(sessionUser);
  });

  test("answers 429 with Retry-After when the caller already holds its share, while others still get in", async () => {
    const limiter = new ConcurrencyLimiter(3, { maxPerKey: 1 });
    const mine = limiter.tryAcquire("user_1");
    const handler = vi.fn(okResponse);

    const response = await limitedRoute(limiter, handler)(postJson('{"a":"x"}'), {});

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("7");
    // Its own code, not the rate limit's: the caller waits for its own request rather than slowing down.
    await expect(response.json()).resolves.toMatchObject({ code: "concurrency_limit_reached" });
    expect(handler).not.toHaveBeenCalled();
    expect(limiter.tryAcquire("user_2").ok).toBe(true);
    if (mine.ok) mine.release();
  });

  test("takes no slot, and is never refused for one, when appliesTo says the request is cheap", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const held = limiter.tryAcquire("someone_else");
    const handler = vi.fn(okResponse);
    const route = withV3ApiWrapper({
      auth: "session",
      schemas: { body: z.object({ a: z.string() }) },
      concurrency: {
        limiter,
        retryAfterSeconds: 7,
        appliesTo: (req) => new URL(req.url).searchParams.get("cheap") !== "true",
      },
      handler,
    });
    const post = (query: string) =>
      new NextRequest(`http://localhost/api/internal/surveys/import/stream${query}`, {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: '{"a":"x"}',
      });

    expect((await route(post("?cheap=true"), {})).status).toBe(200);
    expect(limiter.inFlight).toBe(1);
    expect((await route(post(""), {})).status).toBe(503);
    if (held.ok) held.release();
  });

  test("does not take a slot for an unauthenticated or rate-limited request", async () => {
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    const limiter = new ConcurrencyLimiter(1);
    const route = limitedRoute(limiter, okResponse);

    mockGetSession.mockResolvedValueOnce(null);
    expect((await route(postJson('{"a":"x"}'), {})).status).toBe(401);

    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("slow down", 60));
    expect((await route(postJson('{"a":"x"}'), {})).status).toBe(429);

    expect(limiter.inFlight).toBe(0);
  });

  test("refuses a rate-limited caller for its rate limit even when every slot is taken", async () => {
    // The rate limit answers first: a caller over it hears 429 and when to retry, not that the server
    // is busy, and never takes a slot it was not going to use.
    const { applyRateLimit } = await import("@/modules/core/rate-limit/helpers");
    const limiter = new ConcurrencyLimiter(1);
    const held = limiter.tryAcquire("someone_else");
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("slow down", 60));

    const response = await limitedRoute(limiter, okResponse)(postJson('{"a":"x"}'), {});

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({ code: "too_many_requests" });
    if (held.ok) held.release();
  });

  test("frees the slot after a plain response, and after a request that fails validation", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const route = limitedRoute(limiter, okResponse);

    const ok = await route(postJson('{"a":"x"}'), {});
    await ok.text();
    const invalid = await route(postJson('{"b":1}'), {});

    expect(ok.status).toBe(200);
    expect(invalid.status).toBe(400);
    expect(limiter.inFlight).toBe(0);
  });

  test("frees the slot when the handler throws", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const route = limitedRoute(limiter, () => Promise.reject(new Error("boom")));

    const response = await route(postJson('{"a":"x"}'), {});

    expect(response.status).toBe(500);
    expect(limiter.inFlight).toBe(0);
  });

  test("keeps the slot while a streamed body is still being sent, and frees it at the end", async () => {
    const limiter = new ConcurrencyLimiter(1);
    let finish: (() => void) | undefined;
    const route = limitedRoute(limiter, () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"type":"start"}\n'));
              finish = () => controller.close();
            },
          })
        )
      )
    );

    const streaming = await route(postJson('{"a":"x"}'), {});
    const whileStreaming = await route(postJson('{"a":"x"}'), {});
    const read = streaming.text();
    finish?.();
    await read;

    expect(whileStreaming.status).toBe(503);
    expect(limiter.inFlight).toBe(0);
  });

  test("frees the slot when the client cancels the stream", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const route = limitedRoute(limiter, () =>
      Promise.resolve(new Response(new ReadableStream<Uint8Array>({ pull() {} })))
    );

    const streaming = await route(postJson('{"a":"x"}'), {});
    expect(limiter.inFlight).toBe(1);
    await streaming.body?.cancel();

    expect(limiter.inFlight).toBe(0);
  });

  test("frees the slot when the client disconnects, even though nobody reads or cancels the body", async () => {
    // Next returns early from piping a body to a response the client already closed: it neither reads
    // nor cancels it. The request signal is the only thing that fires.
    const limiter = new ConcurrencyLimiter(1);
    const client = new AbortController();
    const route = limitedRoute(limiter, () =>
      Promise.resolve(new Response(new ReadableStream<Uint8Array>({ pull() {} })))
    );

    const response = await route(
      new NextRequest("http://localhost/api/internal/surveys/import/stream", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: '{"a":"x"}',
        signal: client.signal,
      }),
      {}
    );
    expect(response.status).toBe(200);
    expect(limiter.inFlight).toBe(1);

    client.abort();

    expect(limiter.inFlight).toBe(0);
  });

  test("a client that hangs up early keeps its slot until the handler is done with the request", async () => {
    // Freeing the slot on the abort itself would let a client open a request, hang up straight away and
    // open the next, each leaving a body parse and handler running past the limit.
    const limiter = new ConcurrencyLimiter(1);
    const client = new AbortController();
    let finishHandler: (() => void) | undefined;
    let handlerStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      handlerStarted = resolve;
    });
    const route = limitedRoute(limiter, async () => {
      handlerStarted?.();
      await new Promise<void>((resolve) => {
        finishHandler = resolve;
      });
      return new Response(new ReadableStream<Uint8Array>({ pull() {} }));
    });

    const pending = route(
      new NextRequest("http://localhost/api/internal/surveys/import/stream", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: '{"a":"x"}',
        signal: client.signal,
      }),
      {}
    );
    await started;
    client.abort();

    expect(limiter.inFlight).toBe(1);
    expect((await route(postJson('{"a":"x"}'), {})).status).toBe(503);

    finishHandler?.();
    await pending;

    expect(limiter.inFlight).toBe(0);
  });

  test("frees the slot when the response cannot be handed to its body", async () => {
    // A locked body cannot be wrapped. Rare, but the slot would otherwise stay taken until a restart.
    const limiter = new ConcurrencyLimiter(1);
    const route = limitedRoute(limiter, () => {
      const locked = new Response(new ReadableStream<Uint8Array>({ pull() {} }), {
        headers: { "X-Request-Id": "req_locked" },
      });
      locked.body?.getReader();
      return Promise.resolve(locked);
    });

    const response = await route(postJson('{"a":"x"}'), {});

    expect(response.status).toBe(500);
    expect(limiter.inFlight).toBe(0);
  });

  test("a disconnect after the body settled releases nothing twice", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const client = new AbortController();
    const route = limitedRoute(limiter, okResponse);

    const response = await route(
      new NextRequest("http://localhost/api/internal/surveys/import/stream", {
        method: "POST",
        headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
        body: '{"a":"x"}',
        signal: client.signal,
      }),
      {}
    );
    await response.text();
    const other = limiter.tryAcquire("someone_else");
    client.abort();

    expect(limiter.inFlight).toBe(1);
    if (other.ok) other.release();
  });

  test.each([0, -3, 1.5])("refuses to build a route with retryAfterSeconds %s", (retryAfterSeconds) => {
    expect(() =>
      withV3ApiWrapper({
        auth: "session",
        concurrency: { limiter: new ConcurrencyLimiter(1), retryAfterSeconds },
        handler: () => Promise.resolve(new Response(null)),
      })
    ).toThrow(/retryAfterSeconds must be a positive integer/);
  });
});

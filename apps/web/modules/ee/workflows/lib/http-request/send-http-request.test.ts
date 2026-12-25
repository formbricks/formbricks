import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type WorkflowHttpCall, sendWorkflowHttpRequest } from "./send-http-request";

const flags = vi.hoisted(() => ({
  allowInternal: false,
  allowWebhooksInternal: false,
  allowPlainHttp: false,
}));

vi.mock("@/lib/constants", () => ({
  // The Webhooks integration's switch; workflows read only their own (DANGEROUSLY_ALLOW_WORKFLOW_INTERNAL_URLS).
  get DANGEROUSLY_ALLOW_WEBHOOK_INTERNAL_URLS() {
    return flags.allowWebhooksInternal;
  },
  get WORKFLOW_ALLOW_INTERNAL_URLS() {
    return flags.allowInternal;
  },
  get ALLOW_WORKFLOW_PLAIN_HTTP() {
    return flags.allowPlainHttp;
  },
}));

const pinnedDispatchers = vi.hoisted(() => [] as unknown[]);

// The real SSRF check and dispatcher, recorded so a test can tell fetch got the pinned one.
vi.mock("@/lib/utils/validate-webhook-url", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/utils/validate-webhook-url")>();
  return {
    ...actual,
    createPinnedDispatcher: vi.fn((...args: Parameters<typeof actual.createPinnedDispatcher>) => {
      const dispatcher = actual.createPinnedDispatcher(...args);
      pinnedDispatchers.push(dispatcher);
      return dispatcher;
    }),
  };
});

vi.mock("@formbricks/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// An IP literal: the address check runs for real without a DNS lookup.
const PUBLIC_URL = "https://93.184.216.34/hook";

const call = (overrides: Partial<WorkflowHttpCall> = {}): WorkflowHttpCall => ({
  method: "POST",
  url: PUBLIC_URL,
  headers: { "content-type": "application/json", authorization: "Bearer secret" },
  body: '{"a":1}',
  ...overrides,
});

const response = (status: number, body = "", headers: Record<string, string> = {}) =>
  new Response(status === 204 || status === 304 ? null : body, { status, headers });

const stubFetch = (...responses: (Response | Error)[]) => {
  const queue = [...responses];
  const fetchMock = vi.fn((_url: string, _init: RequestInit) => {
    const next = queue.shift();
    if (!next) return Promise.reject(new Error("unexpected fetch"));
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(next);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const sleep = vi.fn((_ms: number) => Promise.resolve());

beforeEach(() => {
  flags.allowInternal = false;
  flags.allowWebhooksInternal = false;
  flags.allowPlainHttp = false;
  sleep.mockClear();
  pinnedDispatchers.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sendWorkflowHttpRequest", () => {
  test("sends the call once and returns the response", async () => {
    const fetchMock = stubFetch(response(201, '{"id":"c_1"}', { "content-type": "application/json" }));

    const result = await sendWorkflowHttpRequest(call(), { retries: 3, sleep });

    expect(result).toMatchObject({
      attempts: 1,
      error: null,
      response: { status: 201, contentType: "application/json", bodyText: '{"id":"c_1"}', truncated: false },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("sends through a dispatcher pinned to the checked address, with a timeout signal", async () => {
    const fetchMock = stubFetch(response(200));

    await sendWorkflowHttpRequest(call(), { retries: 0, sleep });

    const init = fetchMock.mock.calls[0][1] as RequestInit & { dispatcher?: unknown };
    expect(pinnedDispatchers).toHaveLength(1);
    expect(init.dispatcher).toBe(pinnedDispatchers[0]);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  test("never follows a redirect: the 3xx is the response", async () => {
    const fetchMock = stubFetch(response(302, "", { location: "http://169.254.169.254/" }));
    flags.allowInternal = true; // Even where internal URLs are allowed.

    const result = await sendWorkflowHttpRequest(call(), { retries: 3, sleep });

    expect(result.response?.status).toBe(302);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  });

  test("retries timeouts, 429 and 5xx three times with growing waits, then gives the last answer", async () => {
    stubFetch(response(503), response(429), new DOMException("timed out", "TimeoutError"), response(500));

    const result = await sendWorkflowHttpRequest(call(), { retries: 3, sleep });

    expect(result.attempts).toBe(4);
    expect(result.response?.status).toBe(500);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1_000, 2_000, 4_000]);
  });

  test("stops retrying at the first answer that is not retryable", async () => {
    const fetchMock = stubFetch(response(503), response(404));

    const result = await sendWorkflowHttpRequest(call(), { retries: 3, sleep });

    expect(result.response?.status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("a Send test request (no retries) makes exactly one attempt", async () => {
    const fetchMock = stubFetch(response(503));

    const result = await sendWorkflowHttpRequest(call(), { retries: 0, sleep });

    expect(result.response?.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("a timeout with no answer at all reports an error, not a response", async () => {
    stubFetch(new DOMException("timed out", "TimeoutError"));

    const result = await sendWorkflowHttpRequest(call(), { retries: 0, sleep });

    expect(result.response).toBeNull();
    expect(result.error).toMatch(/timed out/i);
  });

  describe("inside a run's time limit and on a stopping server (ADR 0088)", () => {
    const T0 = Date.parse("2026-12-04T10:00:00.000Z");
    /** A clock that reads each value in turn, then stays on the last. */
    const clock = (...offsetsMs: number[]) => {
      const queue = [...offsetsMs];
      return () => new Date(T0 + (queue.length > 1 ? queue.shift()! : queue[0]));
    };
    const timedOut = () => new DOMException("timed out", "TimeoutError");

    test("a try waits the time the run has left when that is less, and a cut try is reported as cut at the deadline", async () => {
      const timeout = vi.spyOn(AbortSignal, "timeout");
      stubFetch(timedOut());

      const result = await sendWorkflowHttpRequest(call(), {
        retries: 3,
        timeoutMs: 30_000,
        deadline: new Date(T0 + 3_000),
        now: clock(0, 3_000),
        sleep,
      });

      expect(timeout).toHaveBeenCalledWith(3_000);
      expect(result).toMatchObject({ response: null, attempts: 1, cutAtDeadline: true });
      expect(sleep).not.toHaveBeenCalled();
    });

    test("a try with time to spare waits its full timeout and is retried as before", async () => {
      const timeout = vi.spyOn(AbortSignal, "timeout");
      stubFetch(timedOut(), response(200));

      const result = await sendWorkflowHttpRequest(call(), {
        retries: 3,
        timeoutMs: 30_000,
        deadline: new Date(T0 + 300_000),
        now: clock(0),
        sleep,
      });

      expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([30_000, 30_000]);
      expect(result.response?.status).toBe(200);
      expect(result.cutAtDeadline).toBeUndefined();
    });

    test("no further try starts when its wait would end past the deadline; the last answer is the result", async () => {
      const fetchMock = stubFetch(response(503), response(200));

      const result = await sendWorkflowHttpRequest(call(), {
        retries: 3,
        timeoutMs: 30_000,
        deadline: new Date(T0 + 10_000),
        // The first answer comes at 9.5 s: the 1 s wait before a retry would end past the deadline.
        now: clock(0, 9_500),
        sleep,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ attempts: 1, response: { status: 503 } });
      expect(result.cutAtDeadline).toBeUndefined();
    });

    test("on a stopping server the try in flight finishes and no further try is made", async () => {
      const fetchMock = stubFetch(response(503), response(200));
      let stopping = false;
      fetchMock.mockImplementationOnce(() => {
        stopping = true;
        return Promise.resolve(response(503));
      });

      const result = await sendWorkflowHttpRequest(call(), {
        retries: 3,
        timeoutMs: 30_000,
        isStopping: () => stopping,
        sleep,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ attempts: 1, response: { status: 503 } });
    });
  });

  test("refuses a private address unless internal URLs are allowed, and never retries it", async () => {
    const fetchMock = stubFetch(response(200));

    const refused = await sendWorkflowHttpRequest(call({ url: "https://10.0.0.5/hook" }), {
      retries: 3,
      sleep,
    });

    expect(refused).toMatchObject({ response: null, attempts: 1 });
    expect(refused.error).toMatch(/private or internal/);
    expect(fetchMock).not.toHaveBeenCalled();

    flags.allowInternal = true;
    const allowed = await sendWorkflowHttpRequest(call({ url: "https://10.0.0.5/hook" }), {
      retries: 3,
      sleep,
    });
    expect(allowed.response?.status).toBe(200);
  });

  test("the Webhooks integration's switch alone does not open private addresses to workflows", async () => {
    // DANGEROUSLY_ALLOW_WEBHOOK_INTERNAL_URLS on, DANGEROUSLY_ALLOW_WORKFLOW_INTERNAL_URLS off: workflows
    // read only their own switch, on Cloud and self-hosted alike.
    const fetchMock = stubFetch(response(200));
    flags.allowWebhooksInternal = true;

    const refused = await sendWorkflowHttpRequest(call({ url: "https://10.0.0.5/hook" }), {
      retries: 0,
      sleep,
    });

    expect(refused.error).toMatch(/private or internal/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("refuses plain HTTP unless the instance allows it", async () => {
    const fetchMock = stubFetch(response(200));

    const refused = await sendWorkflowHttpRequest(call({ url: "http://93.184.216.34/hook" }), {
      retries: 3,
      sleep,
    });
    expect(refused.error).toMatch(/HTTPS/);
    expect(fetchMock).not.toHaveBeenCalled();

    flags.allowPlainHttp = true;
    const allowed = await sendWorkflowHttpRequest(call({ url: "http://93.184.216.34/hook" }), {
      retries: 3,
      sleep,
    });
    expect(allowed.response?.status).toBe(200);
  });

  test("reads at most 1 MB of the response and marks it truncated", async () => {
    stubFetch(response(200, "x".repeat(1024 * 1024 + 10), { "content-type": "text/plain" }));

    const result = await sendWorkflowHttpRequest(call(), { retries: 0, sleep });

    expect(result.response?.bodyText).toHaveLength(1024 * 1024);
    expect(result.response?.truncated).toBe(true);
  });
});

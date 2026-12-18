import { describe, expect, test, vi } from "vitest";
import {
  DOCUMENT_FRESHNESS_FLOOR_SECONDS,
  MIN_DOCUMENT_FRESHNESS_SECONDS,
  withMinimumDocumentFreshness,
} from "./mcp-cimd-freshness";

const FLOOR = `max-age=${DOCUMENT_FRESHNESS_FLOOR_SECONDS}`;
const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1_000).toUTCString();
const isRecent = (date: string | null) => Math.abs(Date.now() - Date.parse(date ?? "")) < 2_000;
const URL_ = "https://vscode.dev/oauth/client-metadata.json";

const through = async (response: Response) => {
  const wrapped = withMinimumDocumentFreshness(() => Promise.resolve(response));
  return wrapped(URL_, {});
};

const respond = (headers: Record<string, string>, status = 200) =>
  new Response(status === 304 ? null : '{"client_id":"x"}', {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

describe("withMinimumDocumentFreshness", () => {
  test.each([
    ["no-store,no-cache,max-age=0", {}],
    ["no-cache", {}],
    ["private, max-age=3600", {}],
    ["max-age=60", {}],
    ["s-maxage=60, max-age=3600", {}],
    ["max-age=600", { age: "400" }],
    ["max-age=600, max-age=600", {}],
    [`max-age=${MIN_DOCUMENT_FRESHNESS_SECONDS}`, {}],
    // Enough at the headers, not after a body read that takes until the plugin's deadline.
    [`max-age=${MIN_DOCUMENT_FRESHNESS_SECONDS + 1}`, {}],
    ["max-age=99999999999999999999", {}],
    ["max-age=abc", {}],
    [", , max-age=60", {}],
    ["max-age=3600", { date: new Date(Date.now() - 3_400_000).toUTCString() }],
    ["max-age=3600", { vary: "*" }],
  ])("raises %s %j to the floor", async (cacheControl, extra: Record<string, string>) => {
    const result = await through(respond({ "cache-control": cacheControl, ...extra }));

    expect(result.headers.get("cache-control")).toBe(FLOOR);
    expect(result.headers.get("age")).toBe("0");
    expect(isRecent(result.headers.get("date"))).toBe(true);
    expect(result.headers.get("vary")).toBeNull();
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ client_id: "x" });
  });

  test.each([
    [{ expires: "Mon, 01 Jan 2024 00:00:00 GMT" }],
    [{ expires: inSeconds(200) }],
    [{ expires: inSeconds(100), date: inSeconds(-3_500) }],
    [{ expires: inSeconds(3_600), age: "3500" }],
  ])(
    "raises a response whose Expires leaves less than the floor: %j",
    async (headers: Record<string, string>) => {
      const result = await through(respond(headers));

      expect(result.headers.get("cache-control")).toBe(FLOOR);
      expect(result.headers.get("expires")).toBeNull();
    }
  );

  test("raises a 304 whose Expires alone would be long enough, since a 304 needs its own max-age", async () => {
    const result = await through(respond({ expires: inSeconds(3_600), etag: '"v1"' }, 304));

    expect(result.headers.get("cache-control")).toBe(FLOOR);
  });

  test.each([
    [{ "cache-control": `public, ${FLOOR}` }],
    [{ "cache-control": "no-transform, max-age=3600, s-maxage=3600" }],
    [{ "cache-control": "max-age=3600", age: "100" }],
    [{ "cache-control": "max-age=3600", date: new Date().toUTCString() }],
    [{ "cache-control": "s-maxage=600, max-age=0" }],
    [{ "cache-control": "public" }],
    [{ expires: inSeconds(3_600) }],
    [{ expires: inSeconds(3_600), date: new Date().toUTCString() }],
    [{ "cache-control": "public", expires: inSeconds(3_600) }],
    [{ expires: "not a date" }],
    [{}],
  ])("leaves %j as it is: already fresh for the floor", async (headers: Record<string, string>) => {
    const response = respond({ ...headers, etag: '"v1"' });

    const result = await through(response);

    expect(result).toBe(response);
  });

  test("raises a 304 without giving it a body", async () => {
    const result = await through(respond({ "cache-control": "no-cache", etag: '"v1"' }, 304));

    expect(result.status).toBe(304);
    expect(result.body).toBeNull();
    expect(result.headers.get("cache-control")).toBe(FLOOR);
    expect(result.headers.get("etag")).toBe('"v1"');
    expect(result.headers.get("age")).toBe("0");
    expect(isRecent(result.headers.get("date"))).toBe(true);
  });

  test.each([[{ "cache-control": "public" }], [{ age: "3500" }], [{}]])(
    "raises a 304 without its own max-age %j, since the plugin would fill the rest from the stored 200",
    async (headers: Record<string, string>) => {
      const result = await through(respond({ ...headers, etag: '"v1"' }, 304));

      expect(result.headers.get("cache-control")).toBe(FLOOR);
      expect(result.headers.get("age")).toBe("0");
      expect(isRecent(result.headers.get("date"))).toBe(true);
    }
  );

  test("gives a fresh 304 that omits Date and Age the current ones, so the stored 200's are not reused", async () => {
    const result = await through(respond({ "cache-control": "max-age=3600", etag: '"v1"' }, 304));

    expect(result.headers.get("cache-control")).toBe("max-age=3600");
    expect(result.headers.get("age")).toBe("0");
    expect(isRecent(result.headers.get("date"))).toBe(true);
  });

  test("keeps the Date and Age a fresh 304 sends", async () => {
    const date = new Date().toUTCString();
    const result = await through(respond({ "cache-control": "max-age=3600", date, age: "5" }, 304));

    expect(result.headers.get("date")).toBe(date);
    expect(result.headers.get("age")).toBe("5");
  });

  test.each([404, 500, 503])("never makes a %i cacheable", async (status) => {
    const response = new Response("down", { status, headers: { "cache-control": "no-store" } });

    expect(await through(response)).toBe(response);
  });

  test("passes a redirected response through, so the plugin still sees that it was redirected", async () => {
    const response = respond({ "cache-control": "no-store" });
    Object.defineProperty(response, "redirected", { value: true });

    expect(await through(response)).toBe(response);
  });

  test("hands the request to the wrapped transport unchanged", async () => {
    const seen: unknown[] = [];
    const init = { headers: new Headers({ accept: "application/json" }), redirect: "manual" as const };
    const wrapped = withMinimumDocumentFreshness((input, requestInit) => {
      seen.push(input, requestInit);
      return Promise.resolve(respond({}));
    });

    await wrapped(URL_, init);

    expect(seen).toEqual([URL_, init]);
  });

  test("leaves the floor after a body read that takes until the plugin's five-second deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // The worst case for `Date`'s one-second granularity: the headers arrive just before a second ends.
      vi.setSystemTime(new Date("2026-12-16T12:00:00.999Z"));
      const result = await through(respond({ "cache-control": "no-store" }));
      vi.setSystemTime(Date.now() + 5_000);

      // As the plugin's computeExpiresAt counts it once the body is read: max-age minus the time since Date.
      const maxAge = Number(/max-age=(\d+)/.exec(result.headers.get("cache-control") ?? "")?.[1]);
      const sinceDate = (Date.now() - Date.parse(result.headers.get("date") ?? "")) / 1_000;
      expect(maxAge - sinceDate).toBeGreaterThanOrEqual(MIN_DOCUMENT_FRESHNESS_SECONDS);
    } finally {
      vi.useRealTimers();
    }
  });
});

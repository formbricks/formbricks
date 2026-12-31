import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TRequestCookies } from "./cookies";
import {
  afterResponse,
  getRequestCookies,
  getRequestHeaders,
  getRequestScope,
  runWithRequestScope,
  withRequestScope,
} from "./index";

const mocks = vi.hoisted(() => ({
  readHostRequestCookies: vi.fn(),
  readHostRequestHeaders: vi.fn(),
  scheduleAfterHostResponse: vi.fn(),
}));

vi.mock("./host", () => mocks);

describe("request scope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("reads the headers of the open scope and does not ask the host", async () => {
    const headers = new Headers({ "user-agent": "scope-agent" });

    const seen = await runWithRequestScope({ headers }, () => getRequestHeaders());

    expect(seen.get("user-agent")).toBe("scope-agent");
    expect(mocks.readHostRequestHeaders).not.toHaveBeenCalled();
  });

  test("keeps the scope across awaits and timers", async () => {
    const headers = new Headers({ "x-request-id": "request-1" });

    const seen = await runWithRequestScope({ headers }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return getRequestHeaders();
    });

    expect(seen.get("x-request-id")).toBe("request-1");
  });

  test("keeps concurrent requests apart", async () => {
    const readAfterTick = async (): Promise<string | null> => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return (await getRequestHeaders()).get("x-request-id");
    };

    const [first, second] = await Promise.all([
      runWithRequestScope({ headers: new Headers({ "x-request-id": "a" }) }, readAfterTick),
      runWithRequestScope({ headers: new Headers({ "x-request-id": "b" }) }, readAfterTick),
    ]);

    expect([first, second]).toEqual(["a", "b"]);
  });

  test("a nested scope replaces the outer one for its handler only", async () => {
    const outer = new Headers({ "x-request-id": "outer" });
    const inner = new Headers({ "x-request-id": "inner" });

    await runWithRequestScope({ headers: outer }, async () => {
      const nested = await runWithRequestScope({ headers: inner }, () => getRequestHeaders());
      expect(nested.get("x-request-id")).toBe("inner");
      expect((await getRequestHeaders()).get("x-request-id")).toBe("outer");
    });
  });

  test("refuses a write to the scope's headers and leaves the request's headers as they were", async () => {
    const headers = new Headers({ cookie: "session=real", "x-formbricks-client-ip": "203.0.113.7" });

    const seen = await runWithRequestScope({ headers }, () => getRequestHeaders());

    expect(() => seen.set("x-formbricks-client-ip", "198.51.100.1")).toThrow("read-only");
    expect(() => seen.append("cookie", "session=forged")).toThrow("read-only");
    expect(() => seen.delete("cookie")).toThrow("read-only");
    expect(Object.fromEntries(headers)).toEqual({
      cookie: "session=real",
      "x-formbricks-client-ip": "203.0.113.7",
    });
  });

  test("the scope's headers can be read, iterated and copied like any Headers", async () => {
    const headers = new Headers({ cookie: "session=real", "user-agent": "scope-agent" });

    const seen = await runWithRequestScope({ headers }, () => getRequestHeaders());
    const copy = new Headers(seen);
    copy.set("user-agent", "changed-in-the-copy");

    expect(seen).toBeInstanceOf(Headers);
    expect(seen.has("cookie")).toBe(true);
    expect([...seen.keys()]).toEqual(["cookie", "user-agent"]);
    expect(copy.get("cookie")).toBe("session=real");
    expect(seen.get("user-agent")).toBe("scope-agent");
  });

  test("falls back to the host when no scope is open", async () => {
    const hostHeaders = new Headers({ "user-agent": "host-agent" });
    mocks.readHostRequestHeaders.mockResolvedValue(hostHeaders);

    expect(getRequestScope()).toBeUndefined();
    expect(await getRequestHeaders()).toBe(hostHeaders);
  });

  test("rejects with the host's error when there is no request at all", async () => {
    mocks.readHostRequestHeaders.mockRejectedValue(new Error("outside a request"));

    await expect(getRequestHeaders()).rejects.toThrow("outside a request");
  });

  test("forEach hands its callback the read-only view, and the scope itself cannot be changed", () => {
    runWithRequestScope({ headers: new Headers({ "x-formbricks-client-ip": "203.0.113.7" }) }, () => {
      const scope = getRequestScope();
      scope?.headers.forEach((_value, _key, parent) => {
        expect(() => parent.set("x-formbricks-client-ip", "198.51.100.1")).toThrow("read-only");
      });
      expect(scope?.headers.get("x-formbricks-client-ip")).toBe("203.0.113.7");
      expect(() => {
        (scope as { headers: Headers }).headers = new Headers();
      }).toThrow(TypeError);
    });
  });

  test("reads and writes cookies through the scope when its server owns the response", async () => {
    const cookies = { get: vi.fn(), set: vi.fn() } as unknown as TRequestCookies;

    const seen = await runWithRequestScope({ headers: new Headers(), cookies }, () => getRequestCookies());

    expect(seen).toBe(cookies);
    expect(mocks.readHostRequestCookies).not.toHaveBeenCalled();
  });

  test("reads and writes cookies through the host when the scope has none, or none is open", async () => {
    const hostCookies = { get: vi.fn(), set: vi.fn() };
    mocks.readHostRequestCookies.mockResolvedValue(hostCookies);

    expect(await runWithRequestScope({ headers: new Headers() }, () => getRequestCookies())).toBe(
      hostCookies
    );
    expect(await getRequestCookies()).toBe(hostCookies);
  });

  test("withRequestScope runs a bare route handler inside the scope of its request", async () => {
    const handler = withRequestScope(async (_request: Request, context: { id: string }) => ({
      id: context.id,
      probe: (await getRequestHeaders()).get("x-scope-probe"),
    }));

    const result = await handler(
      new Request("http://localhost/api", { headers: { "x-scope-probe": "from-request" } }),
      { id: "context-1" }
    );

    expect(result).toEqual({ id: "context-1", probe: "from-request" });
    expect(mocks.readHostRequestHeaders).not.toHaveBeenCalled();
  });

  test("defers work through the scope's own scheduler when it has one", () => {
    const after = vi.fn();
    const task = vi.fn();

    runWithRequestScope({ headers: new Headers(), after }, () => afterResponse(task));

    expect(after).toHaveBeenCalledTimes(1);
    expect(mocks.scheduleAfterHostResponse).not.toHaveBeenCalled();
    expect(task).not.toHaveBeenCalled();
    (after.mock.calls[0][0] as () => unknown)();
    expect(task).toHaveBeenCalledTimes(1);
  });

  test("deferred work still reads its request after the scope has closed", async () => {
    const scheduled: (() => unknown)[] = [];
    const read = vi.fn(async () => (await getRequestHeaders()).get("user-agent"));

    runWithRequestScope(
      { headers: new Headers({ "user-agent": "probe/1" }), after: (task) => scheduled.push(task) },
      () => afterResponse(read)
    );

    await expect(scheduled[0]()).resolves.toBe("probe/1");
  });

  test("defers work through the host when the scope has no scheduler, or none is open", () => {
    const task = vi.fn();

    runWithRequestScope({ headers: new Headers() }, () => afterResponse(task));
    afterResponse(task);

    expect(mocks.scheduleAfterHostResponse).toHaveBeenCalledTimes(2);
    expect(mocks.scheduleAfterHostResponse).toHaveBeenCalledWith(task);
  });

  test("throws when the host cannot defer work, so the caller can run it another way", () => {
    mocks.scheduleAfterHostResponse.mockImplementation(() => {
      throw new Error("outside a request");
    });

    expect(() => afterResponse(vi.fn())).toThrow("outside a request");
  });

  test("a scope opened inside another keeps the outer cookies and after-response hook", async () => {
    const cookies = { get: vi.fn(), getAll: vi.fn(), has: vi.fn(), set: vi.fn(), delete: vi.fn() };
    const after = vi.fn();
    const task = vi.fn();

    await runWithRequestScope({ headers: new Headers({ "x-outer": "1" }), cookies, after }, () =>
      runWithRequestScope({ headers: new Headers({ "x-inner": "1" }) }, async () => {
        expect((await getRequestHeaders()).get("x-inner")).toBe("1");
        expect(await getRequestCookies()).toBe(cookies);
        afterResponse(task);
      })
    );

    expect(after).toHaveBeenCalledTimes(1);
    (after.mock.calls[0][0] as () => unknown)();
    expect(task).toHaveBeenCalledTimes(1);
  });
});

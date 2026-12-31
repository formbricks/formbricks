import { afterEach, describe, expect, test, vi } from "vitest";
import { annotate, linearRequest, loadBackportTickets, resolveDoneStateId } from "./linear-issues.mjs";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const QUERY = "query Q { viewer { id } }";
const ok = reply({ data: { viewer: { id: "v" } } });

// Runs one request with fake timers, so the retry delays cost nothing.
const settle = async (call: Promise<unknown>) => {
  const result = call.then(
    (value) => ({ value }),
    (error: Error) => ({ error })
  );
  await vi.runAllTimersAsync();
  return result;
};

// A cursor that never ends must fail the read, not loop until the job times out.
test("loadBackportTickets fails past its page cap instead of paging forever", async () => {
  const page = { data: { issues: { nodes: [], pageInfo: { hasNextPage: true, endCursor: "next" } } } };
  const fetch = vi.fn(async () => new Response(JSON.stringify(page)));
  vi.stubGlobal("fetch", fetch);

  await expect(loadBackportTickets("key")).rejects.toThrow("more than 20 pages of backport tickets");
  expect(fetch).toHaveBeenCalledTimes(20);
});

describe("Linear reads retry what Linear refuses for a moment", () => {
  test("a 429 waits for its Retry-After, and a 5xx or a network error is retried", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const limited = reply({}, 429, { "retry-after": "2" });
    const fetch = vi.fn().mockResolvedValueOnce(limited).mockResolvedValueOnce(reply({}, 502));
    vi.stubGlobal("fetch", fetch.mockResolvedValueOnce(ok.clone()));
    expect(await settle(linearRequest("key", QUERY, {}))).toEqual({ value: { viewer: { id: "v" } } });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringMatching(/^retry {2}Linear API 429: .* again in 2000 ms$/)
    );

    // Linear names a rate limit by its code; a status other than 429 must not hide it.
    const coded = reply({ errors: [{ message: "slow down", extensions: { code: "RATELIMITED" } }] }, 400);
    const limitedBy400 = vi.fn().mockResolvedValueOnce(coded).mockResolvedValueOnce(ok.clone());
    vi.stubGlobal("fetch", limitedBy400);
    expect(await settle(linearRequest("key", QUERY, {}))).toEqual({ value: { viewer: { id: "v" } } });

    const flaky = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(ok.clone());
    vi.stubGlobal("fetch", flaky);
    expect(await settle(linearRequest("key", QUERY, {}))).toEqual({ value: { viewer: { id: "v" } } });

    // A 200 whose body is cut off is a network error as well.
    const cut = vi.fn().mockResolvedValueOnce(new Response('{"data":')).mockResolvedValueOnce(ok.clone());
    vi.stubGlobal("fetch", cut);
    expect(await settle(linearRequest("key", QUERY, {}))).toEqual({ value: { viewer: { id: "v" } } });
  });

  test("a run's retries share one minute of waiting, then a failed read is not retried", async () => {
    vi.resetModules(); // a run of its own: the budget is per process
    const fresh = await import("./linear-issues.mjs");
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const down = vi.fn(async () => reply({}, 503));
    vi.stubGlobal("fetch", down);
    const started = Date.now();
    for (let read = 0; read < 100; read += 1) await settle(fresh.linearRequest("key", QUERY, {}));
    expect(Date.now() - started).toBe(60000);
    // Fifteen reads retry twice, four seconds each; the other 85 fail on their first attempt.
    expect(down).toHaveBeenCalledTimes(15 * 3 + 85);
  });

  test("gives up after two retries, on a long Retry-After, a timeout or a GraphQL error", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const down = vi.fn(async () => reply({}, 503));
    vi.stubGlobal("fetch", down);
    expect(await settle(linearRequest("key", QUERY, {}))).toMatchObject({
      error: { message: /Linear API 503/ },
    });
    expect(down).toHaveBeenCalledTimes(3);

    const long = vi.fn(async () => reply({}, 429, { "retry-after": "60" }));
    vi.stubGlobal("fetch", long);
    expect(await settle(linearRequest("key", QUERY, {}))).toHaveProperty("error");
    expect(long).toHaveBeenCalledTimes(1);

    const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    const hung = vi.fn().mockRejectedValue(timeout);
    vi.stubGlobal("fetch", hung);
    expect(await settle(linearRequest("key", QUERY, {}))).toEqual({ error: timeout });
    expect(hung).toHaveBeenCalledTimes(1);

    // A slow failure is not retried, nor one whose body timed out: either would spend the job's budget.
    const slow = vi.fn(async () => {
      vi.setSystemTime(Date.now() + 6000);
      return reply({}, 502);
    });
    vi.stubGlobal("fetch", slow);
    expect(await settle(linearRequest("key", QUERY, {}))).toHaveProperty("error");
    expect(slow).toHaveBeenCalledTimes(1);

    const stalled = new Response("x", { status: 502 });
    vi.spyOn(stalled, "json").mockRejectedValue(timeout);
    const stalledBody = vi.fn().mockResolvedValue(stalled);
    vi.stubGlobal("fetch", stalledBody);
    expect(await settle(linearRequest("key", QUERY, {}))).toEqual({ error: timeout });
    expect(stalledBody).toHaveBeenCalledTimes(1);

    const invalid = vi.fn(async () => reply({ errors: [{ message: "bad field" }] }, 400));
    vi.stubGlobal("fetch", invalid);
    expect(await settle(linearRequest("key", QUERY, {}))).toHaveProperty("error");
    expect(invalid).toHaveBeenCalledTimes(1);
  });

  test("a mutation is never retried: a create that reached Linear would be made twice", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => reply({}, 502));
    vi.stubGlobal("fetch", fetch);
    const create = linearRequest("key", "mutation CreateIssue { x }", {});
    expect(await settle(create)).toMatchObject({ error: { message: /Linear API 502/ } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

test("closing never falls back to a canceled state, which the gate reads as a person's decision", async () => {
  const states = [{ id: "c", name: "Canceled", type: "canceled" }];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => reply({ data: { team: { states: { nodes: states } } } }))
  );
  await expect(resolveDoneStateId("key")).rejects.toThrow("No completed workflow state");
});

test("a warning escapes text from Linear, so a newline in it cannot start a workflow command", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  annotate("ENG-1 is archived while Todo\r\n::error::x 100%");
  expect(log).toHaveBeenCalledWith("::warning::ENG-1 is archived while Todo%0D%0A::error::x 100%25");
});

test("an archived open backport is left out, and warned about once even across pages", async () => {
  const archived = {
    id: "a1",
    identifier: "ENG-9",
    title: "Backport to release/6.2: x",
    archivedAt: "2026-12-01",
    state: { name: "Todo", type: "unstarted" },
  };
  const page = (hasNextPage: boolean) => ({
    data: { issues: { nodes: [archived], pageInfo: { hasNextPage, endCursor: hasNextPage ? "2" : null } } },
  });
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(reply(page(true)))
      .mockResolvedValueOnce(reply(page(false)))
  );
  const log = vi.spyOn(console, "log").mockImplementation(() => {});

  expect(await loadBackportTickets("key")).toEqual([]);
  expect(log.mock.calls.filter(([line]) => String(line).startsWith("::warning::ENG-9"))).toHaveLength(1);
});

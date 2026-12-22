import {
  ISSUER,
  KEY,
  load,
  mainPort,
  settle,
  spendingTheAllowance,
  state,
} from "./__mocks__/saml-parse-budget.failures-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

describe("probeSamlResponseParse failure paths", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.workers = [];
    state.throwOnCreate = false;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("answers failed, and keeps serving, when the thread cannot be created", async () => {
    const { probeSamlResponseParse } = await load();
    state.throwOnCreate = true;

    await expect(probeSamlResponseParse("PHIvPg==", KEY, null)).resolves.toEqual({ outcome: "failed" });

    state.throwOnCreate = false;
    const next = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();
    state.workers[0].answer();
    mainPort(state.workers[0]).flush();
    await expect(next).resolves.toMatchObject({ outcome: "parsed" });
  });

  test("fails everything waiting when the worker never becomes ready", async () => {
    const { probeSamlResponseParse } = await load();
    const probes = [
      probeSamlResponseParse("PHIvPg==", KEY, null),
      probeSamlResponseParse("PHIvPg==", KEY, null),
    ];

    await vi.advanceTimersByTimeAsync(5_000);

    await expect(Promise.all(probes)).resolves.toEqual([{ outcome: "failed" }, { outcome: "failed" }]);
    expect(state.workers[0].terminate).toHaveBeenCalled();
  });

  test("answers failed when the worker dies mid-job, and the next job gets a fresh worker", async () => {
    const { probeSamlResponseParse } = await load();
    const first = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();

    state.workers[0].emit("exit", 1);
    await expect(first).resolves.toEqual({ outcome: "failed" });

    const second = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    expect(state.workers).toHaveLength(2);
    state.workers[1].ready();
    mainPort(state.workers[1]).flush();
    await settle();
    state.workers[1].answer();
    mainPort(state.workers[1]).flush();
    await expect(second).resolves.toMatchObject({ outcome: "parsed" });
  });

  test("counts running out of heap mid-job as the response's cost, not a server failure", async () => {
    const { probeSamlResponseParse } = await load();
    const probe = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();

    state.workers[0].emit("error", Object.assign(new Error("heap"), { code: "ERR_WORKER_OUT_OF_MEMORY" }));

    await expect(probe).resolves.toEqual({ outcome: "too_costly", reason: "memory" });
  });

  test("takes an answer waiting behind a stalled main thread instead of blaming the response", async () => {
    const { probeSamlResponseParse, SAML_PARSE_TIME_BUDGET_MS } = await load();
    const probe = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();

    // The worker answered in 5 ms, but the main thread did not get to it before the budget timer fired.
    state.workers[0].answer(5);
    await vi.advanceTimersByTimeAsync(SAML_PARSE_TIME_BUDGET_MS);

    await expect(probe).resolves.toMatchObject({ outcome: "parsed", ms: 5 });
    expect(state.workers[0].terminate).not.toHaveBeenCalled();
  });

  test("judges the time the worker measured, not the time the answer took to arrive", async () => {
    const { probeSamlResponseParse, SAML_PARSE_TIME_BUDGET_MS } = await load();
    const probe = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();

    state.workers[0].answer(SAML_PARSE_TIME_BUDGET_MS + 50);
    mainPort(state.workers[0]).flush();

    await expect(probe).resolves.toEqual({ outcome: "too_costly", reason: "time" });
  });

  test("terminates the worker and answers too_costly when nothing comes back within the budget", async () => {
    const { probeSamlResponseParse, SAML_PARSE_TIME_BUDGET_MS } = await load();
    const probe = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();

    await vi.advanceTimersByTimeAsync(SAML_PARSE_TIME_BUDGET_MS);

    await expect(probe).resolves.toEqual({ outcome: "too_costly", reason: "time" });
    expect(state.workers[0].terminate).toHaveBeenCalled();
  });

  test("answers busy once this process has spent its main-thread parse allowance, and recovers with time", async () => {
    const budget = await load();
    const { probeSamlResponseParse } = budget;
    const probes = [
      probeSamlResponseParse("PHIvPg==", KEY, null),
      probeSamlResponseParse("PHIvPg==", KEY, null),
    ];
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    for (const ms of spendingTheAllowance(budget)) {
      await settle();
      state.workers[0].answer(ms);
      mainPort(state.workers[0]).flush();
    }
    for (const probe of await Promise.all(probes)) expect(probe.outcome).toBe("parsed");

    await expect(probeSamlResponseParse("PHIvPg==", KEY, null)).resolves.toEqual({ outcome: "busy" });

    await vi.advanceTimersByTimeAsync(1_000);
    const later = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].answer();
    mainPort(state.workers[0]).flush();
    await expect(later).resolves.toMatchObject({ outcome: "parsed" });
  });

  test("answers busy for a job queued before the allowance ran out, once the job ahead of it spends it", async () => {
    const budget = await load();
    const { probeSamlResponseParse } = budget;
    // All are accepted while the whole allowance is left.
    const spenders = [
      probeSamlResponseParse("PHIvPg==", KEY, null),
      probeSamlResponseParse("PHIvPg==", KEY, null),
    ];
    const last = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    for (const ms of spendingTheAllowance(budget)) {
      await settle();
      state.workers[0].answer(ms);
      mainPort(state.workers[0]).flush();
    }
    for (const probe of await Promise.all(spenders)) expect(probe.outcome).toBe("parsed");

    await settle();
    state.workers[0].answer(5);
    mainPort(state.workers[0]).flush();

    await expect(last).resolves.toEqual({ outcome: "busy" });

    // A response refused as busy costs nothing: 10 ms of refill is enough for the next one.
    await vi.advanceTimersByTimeAsync(10);
    const third = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].answer(1);
    mainPort(state.workers[0]).flush();
    await expect(third).resolves.toMatchObject({ outcome: "parsed" });
  });

  // ENG-7054: jackson would throw on it at once and spend nothing more, so it is answered as such even once the
  // allowance is spent, and charges none of it.
  test("answers unreadable for a response saml20 cannot parse, without touching the allowance", async () => {
    const budget = await load();
    const { probeSamlResponseParse } = budget;
    const spenders = [
      probeSamlResponseParse("PHIvPg==", KEY, null),
      probeSamlResponseParse("PHIvPg==", KEY, null),
    ];
    const junk = probeSamlResponseParse("bm90LXhtbA==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    for (const ms of spendingTheAllowance(budget)) {
      await settle();
      state.workers[0].answer(ms);
      mainPort(state.workers[0]).flush();
    }
    for (const probe of await Promise.all(spenders)) expect(probe.outcome).toBe("parsed");
    const allowance = globalThis.samlParsePool!.allowanceMs;
    expect(allowance).toBeLessThanOrEqual(0);

    await settle();
    state.workers[0].answerUnreadable();
    mainPort(state.workers[0]).flush();

    await expect(junk).resolves.toEqual({ outcome: "unreadable" });
    expect(globalThis.samlParsePool!.allowanceMs).toBe(allowance);
  });

  test("lets jackson decide when a worker from before the field leaves `readable` out", async () => {
    const { probeSamlResponseParse } = await load();
    const probe = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();
    const job = state.workers[0].port.inbox.shift() as { id: number };

    state.workers[0].port.postMessage({ id: job.id, ms: 5, claims: { issuer: ISSUER } });
    mainPort(state.workers[0]).flush();

    await expect(probe).resolves.toMatchObject({ outcome: "parsed", ms: 5 });
  });

  // Unreachable from the real worker (an unreadable response names no issuer, so nothing is decrypted), but were it to
  // happen the pool must not answer on its own after decryption began (ENG-6646).
  test("fails a job found unreadable after it began decrypting, rather than answering it", async () => {
    const { probeSamlResponseParse } = await load();
    const probe = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();
    state.workers[0].decrypting();
    state.workers[0].answerUnreadable();
    mainPort(state.workers[0]).flush();

    await expect(probe).resolves.toEqual({
      outcome: "refused_encrypted",
      issuer: ISSUER,
      cause: { reason: "failed" },
    });
  });

  test("ignores a stale answer for a job it no longer runs", async () => {
    const { probeSamlResponseParse } = await load();
    const probe = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();

    state.workers[0].port.postMessage({ id: 9_999, ms: 1, readable: true, claims: {} });
    mainPort(state.workers[0]).flush();
    state.workers[0].answer(7);
    mainPort(state.workers[0]).flush();

    await expect(probe).resolves.toMatchObject({ outcome: "parsed", ms: 7 });
  });
});

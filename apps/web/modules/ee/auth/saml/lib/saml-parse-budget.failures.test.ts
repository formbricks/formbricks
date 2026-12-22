import {
  FakeWorker,
  ISSUER,
  KEY,
  load,
  mainPort,
  settle,
  spendingTheAllowance,
  state,
} from "./__mocks__/saml-parse-budget.failures-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SamlDecryption } from "./saml-parse-worker";

describe("probeSamlResponseParse failure paths", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.workers = [];
    state.throwOnCreate = false;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** One job through a fresh worker, which says it is decrypting and then answers in 5 ms with `decryption`. */
  const probeAnswered = async (decryption: SamlDecryption) => {
    const { probeSamlResponseParse } = await load();
    const probe = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();
    state.workers[0].decrypting();
    state.workers[0].answer(5, decryption);
    mainPort(state.workers[0]).flush();
    return probe;
  };

  /** A fresh worker holding one job, with nothing answered yet. */
  const holdingOneJob = async () => {
    const budget = await load();
    const probe = budget.probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();
    return { ...budget, probe, worker: state.workers[0] };
  };

  test("leaves a response whose decrypted assertion is past the bounds for jackson to answer, with its sizes (ENG-6646)", async () => {
    const refusal = { reason: "markup", markup: 13_002, depth: 2, decryptedBytes: 52_400 } as const;

    await expect(probeAnswered({ decrypted: true, refusal })).resolves.toEqual({
      outcome: "refused_encrypted",
      issuer: ISSUER,
      cause: refusal,
    });
  });

  // ENG-6646: once the worker has begun decrypting, how the job ends can depend on the plaintext, so no end but parsed
  // or busy is answered as it is.
  test("leaves a job that ran past the budget once decrypting for jackson to answer", async () => {
    const { probe, worker, SAML_PARSE_TIME_BUDGET_MS } = await holdingOneJob();
    worker.decrypting();
    mainPort(worker).flush();

    await vi.advanceTimersByTimeAsync(SAML_PARSE_TIME_BUDGET_MS);

    await expect(probe).resolves.toEqual({
      outcome: "refused_encrypted",
      issuer: ISSUER,
      cause: { reason: "time" },
    });
  });

  test("reads a decrypting notice waiting behind a stalled main thread before it judges the job", async () => {
    const { probe, worker, SAML_PARSE_TIME_BUDGET_MS } = await holdingOneJob();
    // Posted, but the main thread did not get to it before the budget timer fired.
    worker.decrypting();

    await vi.advanceTimersByTimeAsync(SAML_PARSE_TIME_BUDGET_MS);

    await expect(probe).resolves.toEqual({
      outcome: "refused_encrypted",
      issuer: ISSUER,
      cause: { reason: "time" },
    });
  });

  test("leaves a job the worker measured past the budget once decrypting for jackson to answer", async () => {
    const { probe, worker, SAML_PARSE_TIME_BUDGET_MS } = await holdingOneJob();
    worker.decrypting();
    worker.answer(SAML_PARSE_TIME_BUDGET_MS + 50, { decrypted: false });
    mainPort(worker).flush();

    await expect(probe).resolves.toEqual({
      outcome: "refused_encrypted",
      issuer: ISSUER,
      cause: { reason: "time" },
    });
  });

  test("leaves a job that ran out of heap once decrypting for jackson to answer", async () => {
    const { probe, worker } = await holdingOneJob();
    worker.decrypting();
    mainPort(worker).flush();

    worker.emit("error", Object.assign(new Error("heap"), { code: "ERR_WORKER_OUT_OF_MEMORY" }));

    await expect(probe).resolves.toEqual({
      outcome: "refused_encrypted",
      issuer: ISSUER,
      cause: { reason: "memory" },
    });
  });

  test("leaves a job whose worker died once decrypting for jackson to answer", async () => {
    const { probe, worker } = await holdingOneJob();
    worker.decrypting();
    mainPort(worker).flush();

    worker.emit("exit", 1);

    await expect(probe).resolves.toEqual({
      outcome: "refused_encrypted",
      issuer: ISSUER,
      cause: { reason: "failed" },
    });
  });

  // A worker can throw a non-Error value, which its "error" event passes on as is. It is a plain failure, and
  // reading it must not throw: `"code" in` a string would.
  test("leaves a job whose worker threw a string once decrypting for jackson to answer", async () => {
    const { probe, worker } = await holdingOneJob();
    worker.decrypting();
    mainPort(worker).flush();

    worker.emit("error", "boom");

    await expect(probe).resolves.toEqual({
      outcome: "refused_encrypted",
      issuer: ISSUER,
      cause: { reason: "failed" },
    });
  });

  test("reads a decrypting notice the main thread had not got to when the worker died", async () => {
    const { probe, worker } = await holdingOneJob();
    // Posted, but not yet read when the worker runs out of heap.
    worker.decrypting();

    worker.emit("error", Object.assign(new Error("heap"), { code: "ERR_WORKER_OUT_OF_MEMORY" }));

    await expect(probe).resolves.toEqual({
      outcome: "refused_encrypted",
      issuer: ISSUER,
      cause: { reason: "memory" },
    });
  });

  // Once the allowance is spent, a job that began decrypting answers busy however it ended, as one whose assertion
  // did not decrypt does: otherwise busy itself would say how the plaintext fared.
  test.each([
    ["did not decrypt", (worker: FakeWorker) => worker.answer(5, { decrypted: false })],
    [
      "was refused by the bounds once decrypted",
      (worker: FakeWorker) =>
        worker.answer(5, {
          decrypted: true,
          refusal: { reason: "depth", markup: 10, depth: 300, decryptedBytes: 900 },
        }),
    ],
    ["was measured past the budget", (worker: FakeWorker) => worker.answer(10_000, { decrypted: false })],
    [
      "ran out of heap",
      (worker: FakeWorker) =>
        worker.emit("error", Object.assign(new Error("heap"), { code: "ERR_WORKER_OUT_OF_MEMORY" })),
    ],
    ["killed its worker", (worker: FakeWorker) => worker.emit("exit", 1)],
  ])("answers busy once the allowance is spent, for a decrypting job that %s", async (_name, end) => {
    const budget = await load();
    const { probeSamlResponseParse } = budget;
    // All three are accepted while the whole allowance is left.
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
    state.workers[0].decrypting();
    mainPort(state.workers[0]).flush();
    end(state.workers[0]);
    mainPort(state.workers[0]).flush();

    await expect(last).resolves.toEqual({ outcome: "busy" });
  });

  test("answers busy once main-thread time charged outside a probe has spent the allowance", async () => {
    const { probeSamlResponseParse, chargeMainThreadParse, SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS } =
      await load();

    chargeMainThreadParse(SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS);

    await expect(probeSamlResponseParse("PHIvPg==", KEY, null)).resolves.toEqual({ outcome: "busy" });
  });

  test("floors the allowance debt, so sign-ins are answered again within about two seconds of a burst", async () => {
    const { probeSamlResponseParse, chargeMainThreadParse, SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS } =
      await load();
    // Far more than the allowance, as queued jobs settling after it ran out can charge.
    for (let i = 0; i < 20; i++) chargeMainThreadParse(SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS);
    await expect(probeSamlResponseParse("PHIvPg==", KEY, null)).resolves.toEqual({ outcome: "busy" });

    await vi.advanceTimersByTimeAsync(1_800);
    const next = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();
    state.workers[0].answer();
    mainPort(state.workers[0]).flush();

    await expect(next).resolves.toMatchObject({ outcome: "parsed" });
  });

  test("charges a response that crosses zero in full, never forgiving part of it to the floor", async () => {
    const budget = await load();
    const { probeSamlResponseParse, chargeMainThreadParse, SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS } = budget;
    const { SAML_PARSE_TIME_BUDGET_MS, JACKSON_COST_PER_WORKER_MS } = budget;
    // Leave a sliver of the allowance, then admit a response that parses just within the budget.
    chargeMainThreadParse(SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS - 10);
    const slow = probeSamlResponseParse("PHIvPg==", KEY, null);
    await settle();
    state.workers[0].ready();
    mainPort(state.workers[0]).flush();
    await settle();
    const ms = SAML_PARSE_TIME_BUDGET_MS - 5;
    state.workers[0].answer(ms);
    mainPort(state.workers[0]).flush();
    await expect(slow).resolves.toMatchObject({ outcome: "parsed" });

    // Its whole charge is owed: refilling for less time than it takes to pay it off still answers busy.
    const owed = ms * JACKSON_COST_PER_WORKER_MS - 10;
    await vi.advanceTimersByTimeAsync(Math.floor(((owed - 20) * 1000) / SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS));
    await expect(probeSamlResponseParse("PHIvPg==", KEY, null)).resolves.toEqual({ outcome: "busy" });
  });

  test("fails a decrypted refusal the worker never announced, rather than answer it", async () => {
    const { probe, worker } = await holdingOneJob();
    worker.answer(5, {
      decrypted: true,
      refusal: { reason: "depth", markup: 10, depth: 300, decryptedBytes: 900 },
    });
    mainPort(worker).flush();

    await expect(probe).resolves.toEqual({ outcome: "failed" });
  });

  test("passes a response whose encrypted assertion did not decrypt on to jackson, to fail there alike (ENG-4051)", async () => {
    // A refusal of its own would tell the sender which ciphertexts decrypt.
    await expect(probeAnswered({ decrypted: false })).resolves.toMatchObject({ outcome: "parsed" });
  });

  test("passes a decrypted assertion within the bounds on to jackson (ENG-4051)", async () => {
    await expect(probeAnswered({ decrypted: true, refusal: null })).resolves.toMatchObject({
      outcome: "parsed",
    });
  });
});

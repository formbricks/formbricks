import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SamlDecryption } from "./saml-parse-worker";

/** Stands in for jackson's SP key; the fake worker never reads it. */
const KEY = "sp-private-key";

const ISSUER = "https://idp.example.com";

// The failure paths of the parse pool, driven through a fake worker so each one can be staged exactly: a worker that
// cannot be created, never starts, dies mid-job, runs out of heap, or answers behind a stalled main thread. The real
// worker is exercised in saml-parse-budget.test.ts.

class FakePort extends EventEmitter {
  peer!: FakePort;
  /** Messages delivered to this port but not yet read, so a test decides when the listener sees them. */
  inbox: unknown[] = [];
  postMessage(message: unknown) {
    this.peer.inbox.push(message);
  }
  close() {}
  unref() {}
  /** Deliver everything waiting to the port's listener. */
  flush() {
    for (const message of this.inbox.splice(0)) this.emit("message", message);
  }
}

class FakeWorker extends EventEmitter {
  port: FakePort;
  terminate = vi.fn(() => {
    this.emit("exit", 1);
    return Promise.resolve(1);
  });
  constructor(_url: URL, options: { workerData: { port: FakePort } }) {
    super();
    this.port = options.workerData.port;
    if (state.throwOnCreate) throw Object.assign(new Error("thread"), { code: "ERR_WORKER_INIT_FAILED" });
    state.workers.push(this);
  }
  unref() {}
  /** The worker side: report ready, or answer a job. */
  ready() {
    this.port.postMessage({ ready: true });
  }
  /** Says it is about to decrypt the job it holds, as the real worker does before it decrypts. */
  decrypting() {
    const job = this.port.inbox[0] as { id: number };
    this.port.postMessage({ id: job.id, decrypting: true, issuer: ISSUER });
  }
  answer(ms = 5, decryption?: SamlDecryption) {
    const job = this.port.inbox.shift() as { id: number };
    this.port.postMessage({ id: job.id, ms, readable: true, claims: { issuer: ISSUER }, decryption });
  }
  /** Answers that saml20 could not parse the job's response, as the real worker does (ENG-7054). */
  answerUnreadable(ms = 1) {
    const job = this.port.inbox.shift() as { id: number };
    this.port.postMessage({ id: job.id, ms, readable: false, claims: {} });
  }
}

const state: { workers: FakeWorker[]; throwOnCreate: boolean } = { workers: [], throwOnCreate: false };

vi.mock("node:worker_threads", () => ({
  Worker: FakeWorker,
  MessageChannel: class {
    port1 = new FakePort();
    port2 = new FakePort();
    constructor() {
      this.port1.peer = this.port2;
      this.port2.peer = this.port1;
    }
  },
  receiveMessageOnPort: (port: FakePort) => {
    const message = port.inbox.shift();
    return message === undefined ? undefined : { message };
  },
}));

vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

/** The main-thread end of the newest worker's channel. */
const mainPort = (worker: FakeWorker) => worker.port.peer;

/** Let the pool's promise callbacks run. */
const settle = () => vi.advanceTimersByTimeAsync(0);

const load = async () => {
  vi.resetModules();
  delete globalThis.samlParsePool;
  return import("./saml-parse-budget");
};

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

  /** Worker times of two responses that between them spend the whole allowance, each within the time budget. */
  const spendingTheAllowance = (budget: Awaited<ReturnType<typeof load>>) => {
    const { SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS, SAML_PARSE_TIME_BUDGET_MS, JACKSON_COST_PER_WORKER_MS } =
      budget;
    const whole = SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS / JACKSON_COST_PER_WORKER_MS;
    // Two responses, one at half of it and one at the rest, so both the single-response and the cumulative charge count.
    expect(whole / 2).toBeLessThanOrEqual(SAML_PARSE_TIME_BUDGET_MS);
    return [whole / 2, whole / 2];
  };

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

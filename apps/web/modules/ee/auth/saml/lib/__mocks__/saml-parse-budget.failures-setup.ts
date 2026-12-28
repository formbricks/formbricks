import { EventEmitter } from "node:events";
import { expect, vi } from "vitest";
import type { SamlDecryption } from "../saml-parse-worker";

/** Stands in for jackson's SP key; the fake worker never reads it. */
export const KEY = "sp-private-key";

export const ISSUER = "https://idp.example.com";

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

export class FakeWorker extends EventEmitter {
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

export const state: { workers: FakeWorker[]; throwOnCreate: boolean } = { workers: [], throwOnCreate: false };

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
export const mainPort = (worker: FakeWorker) => worker.port.peer;

/** Let the pool's promise callbacks run. */
export const settle = () => vi.advanceTimersByTimeAsync(0);

export const load = async () => {
  vi.resetModules();
  delete globalThis.samlParsePool;
  return import("../saml-parse-budget");
};

/** Worker times of two responses that between them spend the whole allowance, each within the time budget. */
export const spendingTheAllowance = (budget: Awaited<ReturnType<typeof load>>) => {
  const { SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS, SAML_PARSE_TIME_BUDGET_MS, JACKSON_COST_PER_WORKER_MS } =
    budget;
  const whole = SAML_MAIN_THREAD_PARSE_ALLOWANCE_MS / JACKSON_COST_PER_WORKER_MS;
  // Two responses, one at half of it and one at the rest, so both the single-response and the cumulative charge count.
  expect(whole / 2).toBeLessThanOrEqual(SAML_PARSE_TIME_BUDGET_MS);
  return [whole / 2, whole / 2];
};

export const setUpSamlParseBudgetTest = () => {
  vi.useFakeTimers();
  state.workers = [];
  state.throwOnCreate = false;
};

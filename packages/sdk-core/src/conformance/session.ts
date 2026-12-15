import { RESULT_EVENT, RESULT_PREFIX, type TConformanceRecord, TIMING } from "@/conformance/protocol";

/** The two timer functions of the runtime baseline, as the fake finds them in its engine. */
export interface TTimers {
  setTimeout: (callback: () => void, delayMs: number) => unknown;
  clearTimeout: (id: unknown) => void;
}

export type THttpAnswer =
  | { kind: "response"; status: number; headers: Record<string, string>; body: string }
  | { kind: "network" }
  /** An `http.response` that is neither shape the bridge allows. */
  | { kind: "malformed"; message: Record<string, unknown> }
  /** No answer within the wait. */
  | { kind: "none" };

export interface TSurveyEnd {
  type: "survey.closed" | "survey.failed";
  reason?: unknown;
}

/** What the checks use: the fake's side of one start, from `start` to `stop`. */
export interface TSession {
  /** Sends any JSON object, including ones the bridge doesn't know, to the shell. */
  send: (message: Record<string, unknown>) => void;
  report: (record: TConformanceRecord) => void;
  delay: (ms: number) => Promise<void>;
  /** Resolves `true` as soon as `condition` holds, or `false` after `maxMs`. */
  waitUntil: (condition: () => boolean, maxMs: number) => Promise<boolean>;
  request: (
    request: { method: "GET" | "POST"; url: string; headers: Record<string, string>; body?: string },
    extraFields?: Record<string, unknown>
  ) => Promise<THttpAnswer>;
  receiveHttpResponse: (message: Record<string, unknown>) => void;
  recordSurveyEnd: (id: string, end: TSurveyEnd) => void;
  surveyEnds: () => ReadonlyMap<string, readonly TSurveyEnd[]>;
  stop: () => void;
  isStopped: () => boolean;
}

const POLL_MS = 50;

export const createSession = (timers: TTimers, sendJson: (json: string) => void): TSession => {
  const active = new Set<unknown>();
  const pendingHttp = new Map<string, (answer: THttpAnswer) => void>();
  const surveyEnds = new Map<string, TSurveyEnd[]>();
  let stopped = false;
  let nextHttpId = 0;

  // Called detached: a browser's `setTimeout` throws "Illegal invocation" with a foreign `this`.
  const { setTimeout: startTimer, clearTimeout: cancelTimer } = timers;

  const send = (message: Record<string, unknown>): void => {
    if (stopped) return;
    try {
      sendJson(JSON.stringify(message));
    } catch {
      // A throwing shell shows up as a failed check later, never as a crash here.
    }
  };

  const delay = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      // A broken shell's `setTimeout` may call back at once, before it returns an id.
      const timer: { id: unknown; fired: boolean } = { id: null, fired: false };
      timer.id = startTimer(() => {
        timer.fired = true;
        active.delete(timer.id);
        resolve();
      }, ms);
      if (!timer.fired) active.add(timer.id);
    });

  const waitUntil = async (condition: () => boolean, maxMs: number): Promise<boolean> => {
    let waited = 0;
    while (!condition()) {
      if (waited >= maxMs || stopped) return condition();
      await delay(POLL_MS);
      waited += POLL_MS;
    }
    return true;
  };

  return {
    send,
    report: (record) => {
      send({
        type: "log",
        level: record.ok ? "info" : "error",
        message: `${RESULT_PREFIX}${JSON.stringify(record)}`,
      });
      send({ type: "event", name: RESULT_EVENT, payload: record });
    },
    delay,
    waitUntil,
    request: async (request, extraFields = {}) => {
      nextHttpId += 1;
      const id = `conformance-http-${nextHttpId.toString()}`;
      let answer: THttpAnswer = { kind: "none" };
      pendingHttp.set(id, (received) => {
        answer = received;
      });
      send({ type: "http.request", id, ...request, timeoutMs: TIMING.httpAnswerMs, ...extraFields });
      await waitUntil(() => answer.kind !== "none", TIMING.httpAnswerMs);
      pendingHttp.delete(id);
      return answer;
    },
    receiveHttpResponse: (message) => {
      const id = message.id;
      if (typeof id !== "string") return;
      const settle = pendingHttp.get(id);
      if (!settle) return;
      pendingHttp.delete(id);
      const { status, headers, body, error } = message;
      if (error === "network" && status === undefined) {
        settle({ kind: "network" });
      } else if (typeof status === "number" && typeof body === "string" && isStringRecord(headers)) {
        settle({ kind: "response", status, headers, body });
      } else {
        settle({ kind: "malformed", message });
      }
    },
    recordSurveyEnd: (id, end) => {
      const ends = surveyEnds.get(id) ?? [];
      ends.push(end);
      surveyEnds.set(id, ends);
    },
    surveyEnds: () => surveyEnds,
    stop: () => {
      stopped = true;
      for (const id of active) cancelTimer(id);
      active.clear();
    },
    isStopped: () => stopped,
  };
};

const isStringRecord = (value: unknown): value is Record<string, string> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((entry) => typeof entry === "string");

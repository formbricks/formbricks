import { sendToShell } from "@/bridge/host";
import { type TTimerId, cancelTimer, startTimer } from "@/bridge/timers";
import { Logger } from "@/lib/common/logger";

/** SDK Core owns the timeout (ENG-7623 #5); the shell gets it only as a hint. */
export const HTTP_TIMEOUT_MS = 10_000;

export type THttpResponse =
  | { ok: true; status: number; headers: Record<string, string>; body: string }
  | { ok: false; error: "network" | "timeout" };

interface TPendingRequest {
  resolve: (response: THttpResponse) => void;
  timer: TTimerId;
}

const pending = new Map<string, TPendingRequest>();
let nextId = 0;

/**
 * The one network log line (ENG-7623 #11): `method url → status` at `debug`, never a body, so no user id,
 * attribute or survey content reaches a log.
 */
const logOutcome = (method: string, url: string, outcome: string): void => {
  Logger.getInstance().debug(`${method} ${url} → ${outcome}`);
};

/**
 * Asks the shell to make an HTTP call; SDK Core never calls the network itself. A request with no answer
 * within `HTTP_TIMEOUT_MS` ends as a network error, and an answer that arrives after that is ignored.
 * One call, no retries: those are the caller's (`lib/common/api.ts`).
 */
export const httpRequest = (request: {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
}): Promise<THttpResponse> =>
  new Promise((resolve) => {
    nextId += 1;
    const id = `http-${nextId.toString()}`;
    const { method, url } = request;
    const timer = startTimer(() => {
      pending.delete(id);
      logOutcome(method, url, "timeout");
      resolve({ ok: false, error: "timeout" });
    }, HTTP_TIMEOUT_MS);
    pending.set(id, {
      resolve: (response) => {
        logOutcome(method, url, response.ok ? response.status.toString() : "network error");
        resolve(response);
      },
      timer,
    });
    sendToShell({ type: "http.request", id, ...request, timeoutMs: HTTP_TIMEOUT_MS });
  });

/** Settles the request `id` names. Unknown and late ids are ignored. */
export const receiveHttpResponse = (message: Record<string, unknown>): void => {
  const id = message.id;
  if (typeof id !== "string") return;
  const request = pending.get(id);
  if (!request) return;
  pending.delete(id);
  cancelTimer(request.timer);

  const { status, headers, body } = message;
  if (message.error !== undefined || typeof status !== "number" || typeof body !== "string") {
    request.resolve({ ok: false, error: "network" });
    return;
  }
  request.resolve({ ok: true, status, headers: isStringRecord(headers) ? headers : {}, body });
};

const isStringRecord = (value: unknown): value is Record<string, string> =>
  typeof value === "object" &&
  value !== null &&
  Object.values(value).every((entry) => typeof entry === "string");

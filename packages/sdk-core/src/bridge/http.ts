import { sendToShell } from "@/bridge/host";
import { type TTimerId, cancelTimer, startTimer } from "@/bridge/timers";

/** SDK Core owns the timeout (ENG-7623 #5); the shell gets it only as a hint. */
export const HTTP_TIMEOUT_MS = 10_000;

export type THttpResponse =
  | { ok: true; status: number; headers: Record<string, string>; body: string }
  | { ok: false; error: "network" };

interface TPendingRequest {
  resolve: (response: THttpResponse) => void;
  timer: TTimerId;
}

const pending = new Map<string, TPendingRequest>();
let nextId = 0;

/**
 * Asks the shell to make an HTTP call; SDK Core never calls the network itself. A request with no answer
 * within `HTTP_TIMEOUT_MS` ends as a network error, and an answer that arrives after that is ignored.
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
    const timer = startTimer(() => {
      pending.delete(id);
      resolve({ ok: false, error: "network" });
    }, HTTP_TIMEOUT_MS);
    pending.set(id, { resolve, timer });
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

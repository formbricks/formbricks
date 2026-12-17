/**
 * The value to reject a promise with, as an `Error`. An `Error` passes through unchanged, so an
 * AbortSignal's reason (a `DOMException` named `AbortError` or `TimeoutError`, or the custom error a
 * caller aborted with) keeps its identity and name. Anything else is wrapped, with the original kept as
 * `cause`.
 */
export const toError = (reason: unknown): Error =>
  reason instanceof Error
    ? reason
    : new Error("Rejected with a value that is not an Error", { cause: reason });

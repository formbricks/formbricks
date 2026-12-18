/** Thrown while rows are read once the client has gone: the work stops instead of finishing for nobody. */
export class ExportCancelledError extends Error {
  constructor() {
    super("The export was cancelled because the client disconnected");
    this.name = "ExportCancelledError";
  }
}

/** Throws `ExportCancelledError` when the request has been aborted; a no-op without a signal. */
export const throwIfCancelled = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new ExportCancelledError();
};

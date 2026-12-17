import { AsyncLocalStorage } from "node:async_hooks";

// Next.js can load the instrumentation hooks and the senders in separate module bundles.
// Both must see the same request-local flag, even when concurrent calls share a destination.
const tracingGlobal = globalThis as typeof globalThis & {
  formbricksUntracedFetch?: AsyncLocalStorage<boolean>;
};
const untracedFetch = (tracingGlobal.formbricksUntracedFetch ??= new AsyncLocalStorage<boolean>());

export const isUntracedFetch = (): boolean => untracedFetch.getStore() === true;

/** Sentry and OpenTelemetry inject headers after fetch starts. Skip both for user-chosen destinations. */
export const fetchWithoutTracing = (url: string, init: RequestInit): Promise<Response> =>
  untracedFetch.run(true, () => fetch(url, init));

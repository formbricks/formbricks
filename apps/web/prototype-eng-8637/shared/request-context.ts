// PROTOTYPE (ENG-8637), throwaway. What replaces Next's request scope outside Next:
// one AsyncLocalStorage per request, holding the headers and the "after response" queue.
import { AsyncLocalStorage } from "node:async_hooks";

export type TRequestScope = { headers: Headers; after: (() => unknown)[] };

const storage = new AsyncLocalStorage<TRequestScope>();

export const getRequestScope = (): TRequestScope => {
  const scope = storage.getStore();
  if (!scope) throw new Error("prototype: called outside a request scope");
  return scope;
};

/** Run `run` inside a new request scope. Callback style too, for Fastify's `onRequest` hook. */
export const enterRequestScope = <T>(headers: Headers, run: (scope: TRequestScope) => T): T => {
  const scope: TRequestScope = { headers, after: [] };
  return storage.run(scope, () => run(scope));
};

/**
 * Run what the request queued with `after()`. Next runs these once the response is sent; the callers
 * here invoke it when the response is handed to the framework, and `setImmediate` yields first.
 */
export const flushAfter = (scope: TRequestScope): void => {
  setImmediate(() => {
    if (process.env.PROTO_TRACE_AFTER && scope.after.length)
      console.log(`after() ran ${scope.after.length} callback(s)`);
    for (const callback of scope.after.splice(0)) {
      void storage
        .run(scope, async () => callback())
        .catch((error) => console.error("prototype: after() callback failed", error));
    }
  });
};

/** Run a Web handler inside a request scope, then run what it queued with `after()`. */
export const runInRequestScope = (request: Request, run: () => Promise<Response>): Promise<Response> =>
  enterRequestScope(request.headers, async (scope) => {
    try {
      return await run();
    } finally {
      flushAfter(scope);
    }
  });

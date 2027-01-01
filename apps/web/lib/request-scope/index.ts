import { AsyncLocalStorage } from "node:async_hooks";
import type { TRequestCookies } from "./cookies";
import {
  readHostRequestCookies,
  readHostRequestHeaders,
  revalidateHostPage,
  scheduleAfterHostResponse,
} from "./host";

export type { TRequestCookie, TRequestCookieOptions, TRequestCookies } from "./cookies";

/**
 * The request that API code is answering, carried through the call tree so that code deep in a
 * handler can read the request headers and defer work until after the response without importing a
 * server framework (ADR 0131).
 *
 * An API wrapper, or the server itself, opens the scope with `runWithRequestScope`. Code that runs
 * with no scope open (pages, an unwrapped route handler) falls back to the host server.
 */
export type TRequestScope = {
  /** The request's headers. Code in the scope gets a read-only view of them. */
  headers: Headers;
  /**
   * The request's cookies, where a write goes out with the response. Set by a server that owns the
   * response; when it is absent the host server reads and writes the cookies.
   */
  cookies?: TRequestCookies;
  /**
   * Defers `task` until the response has been sent. Set by a server that owns the response; when it
   * is absent the host server schedules the task.
   */
  after?: (task: () => unknown) => void;
};

// One store per process, also when a bundler emits this module more than once.
const REQUEST_SCOPE_STORE = Symbol.for("formbricks.request-scope");
type TGlobalWithRequestScope = typeof globalThis & {
  [REQUEST_SCOPE_STORE]?: AsyncLocalStorage<TRequestScope>;
};
const globalWithRequestScope = globalThis as TGlobalWithRequestScope;
const requestScopeStore = (globalWithRequestScope[REQUEST_SCOPE_STORE] ??=
  new AsyncLocalStorage<TRequestScope>());

const HEADER_MUTATORS: ReadonlySet<PropertyKey> = new Set(["append", "delete", "set"]);

const refuseHeaderMutation = (): never => {
  throw new Error("Request headers are read-only inside a request scope");
};

/**
 * A view of `headers` that cannot be changed. Later reads in the same request trust the session
 * cookie and the client address, so a callee that writes to the headers it was handed must fail
 * and not rewrite them. Next.js seals what `headers()` returns for the same reason.
 */
const sealRequestHeaders = (headers: Headers): Headers => {
  const sealed: Headers = new Proxy(headers, {
    get(target, property) {
      if (HEADER_MUTATORS.has(property)) return refuseHeaderMutation;
      // `forEach` hands its callback the object it walks: give it the sealed view, not the real one.
      if (property === "forEach") {
        return (callback: (value: string, key: string, parent: Headers) => void, thisArg?: unknown) => {
          target.forEach((value, key) => {
            callback.call(thisArg, value, key, sealed);
          });
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      // Headers methods need the real object as `this`.
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
  return sealed;
};

/**
 * Run `handler` with `scope` as the current request. A nested call replaces the scope for its handler.
 * The scope shows `scope.headers` as they are, without the framework-internal headers Next.js hides.
 */
export const runWithRequestScope = <TResult>(scope: TRequestScope, handler: () => TResult): TResult => {
  // A wrapper opens its scope with the request's headers only. Inside a scope that already holds the
  // request's cookies or its after-response hook (the API server opens one around every handler), those
  // stay in reach: without this, the wrapper's scope would hide them.
  const enclosing = requestScopeStore.getStore();
  return requestScopeStore.run(
    Object.freeze({
      cookies: enclosing?.cookies,
      after: enclosing?.after,
      ...scope,
      headers: sealRequestHeaders(scope.headers),
    }),
    handler
  );
};

/** The open request scope, or `undefined` when the caller is not inside one. */
export const getRequestScope = (): TRequestScope | undefined => requestScopeStore.getStore();

/**
 * The current request's headers: from the open scope, else from the host server. Rejects when there
 * is no request at all (a job, a script), exactly as the host does.
 */
export const getRequestHeaders = async (): Promise<Headers> =>
  requestScopeStore.getStore()?.headers ?? (await readHostRequestHeaders());

/**
 * The current request's cookies: from the open scope when its server owns the response, else from the
 * host server. Rejects when there is no request at all.
 */
export const getRequestCookies = async (): Promise<TRequestCookies> =>
  requestScopeStore.getStore()?.cookies ?? (await readHostRequestCookies());

/** Mark the page at `path` as out of date, after a write that changes what it shows. */
export const revalidatePage = (path: string): void => {
  revalidateHostPage(path);
};

/**
 * Wrap a route handler that has no API wrapper, so that it runs inside the scope of its request.
 */
export const withRequestScope =
  <TArgs extends [request: Request, ...rest: unknown[]], TResult>(
    handler: (...args: TArgs) => TResult
  ): ((...args: TArgs) => TResult) =>
  (...args) =>
    runWithRequestScope({ headers: args[0].headers }, () => handler(...args));

/**
 * Run `task` once the response has been sent. Throws when there is no request to wait for, so a
 * caller that can also run in a job decides for itself what to do then.
 */
export const afterResponse = (task: () => unknown): void => {
  const scope = requestScopeStore.getStore();
  if (scope?.after) {
    // The task runs after the scope has closed. Run inside it again, it still reads this request's
    // headers and cookies (an audit event records the address and user agent), as a task given to the
    // host does. Only this store is entered again: a trace span of the request has ended by then.
    scope.after(() => requestScopeStore.run(scope, task));
    return;
  }
  scheduleAfterHostResponse(task);
};

import { type NextRequest } from "next/server";
import { z } from "zod";
import { type ConcurrencyLimiter } from "@/app/lib/api/concurrency-limiter";
import { type TRateLimitConfig } from "@/modules/core/rate-limit/types/rate-limit";
import { TAuditAction, TAuditTarget } from "@/modules/ee/audit-logs/types/audit-log";
import { type TArrayBudget } from "./array-budget";
import { type TV3AuditLog, type TV3Authentication } from "./types";

export type TV3Schema = z.ZodType;
type MaybePromise<T> = T | Promise<T>;

/**
 * How a route authenticates. `session` and `none` serve browsers on this origin only: their unsafe
 * methods pass the cross-origin check (`origin-check.ts`), so a script or another site gets a 403 there.
 * `both` checks the session path the same way and leaves API-key callers alone.
 */
export type TV3AuthMode = "none" | "session" | "apiKey" | "both";

export type TV3Schemas = {
  /** A JSON body. */
  body?: TV3Schema;
  /**
   * A `multipart/form-data` body instead of a JSON one, for a route that takes a file upload. The schema
   * sees each field by name: a `string` or a `File`, or an array of them when the name repeats. Anything
   * but `multipart/form-data` is a 415, a body that does not parse or fails the schema a 400.
   */
  formData?: TV3Schema;
  query?: TV3Schema;
  params?: TV3Schema;
};

export type TV3ParsedInput<S extends TV3Schemas | undefined> = S extends object
  ? {
      [K in keyof S as NonNullable<S[K]> extends TV3Schema ? K : never]: z.infer<NonNullable<S[K]>>;
    }
  : Record<string, never>;

export type TV3HandlerParams<TParsedInput = Record<string, never>, TProps = unknown> = {
  req: NextRequest;
  props: TProps;
  authentication: TV3Authentication;
  auditLog?: TV3AuditLog;
  parsedInput: TParsedInput;
  requestId: string;
  instance: string;
};

export type TWithV3ApiWrapperParams<S extends TV3Schemas | undefined, TProps = unknown> = {
  auth?: TV3AuthMode;
  /** Only graph operations opt in; named-resource authorization still applies to every operation. */
  allowKnowledgeGraphOnlyApiKey?: boolean;
  /** Admit a genuinely organization-only key; the operation must enforce its own resource access. */
  allowOrganizationOnlyApiKey?: boolean;
  schemas?: S;
  rateLimit?: boolean;
  customRateLimitConfig?: TRateLimitConfig;
  /**
   * The largest request body this route reads, in bytes. Defaults to `DEFAULT_REQUEST_BODY_LIMIT_BYTES`
   * (2 MB). Applies to declared and undeclared bodies alike, and is enforced while reading, so a body
   * sent without a `Content-Length` header is cut off at the limit rather than buffered whole.
   *
   * Raise it only for a route that genuinely takes a file-sized body, and keep it below Next's
   * `proxyClientMaxBodySize` (`next.config.mjs`). The patched Next (`patches/next@16.4.5.patch`) no longer
   * clones bodies for the proxy, but without the patch Next truncates a longer body before this reader sees
   * it, so the caller would get a 400 for malformed JSON instead of a 413.
   */
  bodyLimitBytes?: number;
  /**
   * The array limits this route's JSON body is held to, in place of `V3_REQUEST_ARRAY_BUDGET` (1,000
   * items per array, 50,000 elements in all). Only for a route whose body is, by design, one long list
   * — a contacts CSV import of up to 10,000 records — and sized from that route's own caps, never
   * "big enough". The depth cap and `bodyLimitBytes` still hold, and the route's schema still bounds
   * every array it declares; this only lets the pre-schema walk reach that schema.
   */
  arrayBudget?: TArrayBudget;
  /**
   * Caps how many requests to this route one server process handles at once; the next one gets a 503
   * `capacity_reached` with `Retry-After`. The slot is taken after authentication and rate limiting and
   * **before the body is read**, so what a caller holds on this process, buffered bytes included, is
   * bounded by the slots it can take (`maxPerKey` on the limiter): a refused request has read nothing
   * (ENG-8055). The price is that a client trickling its upload holds its slot while the body arrives, so
   * the body read has a deadline (`requestBodyReadDeadlineMs`, scaled to `bodyLimitBytes`) and a late body
   * is refused with a 400.
   * The slot is held until the response body is fully sent or cancelled, so a streamed response keeps its
   * slot for as long as it runs, or until the client disconnects. Share one `ConcurrencyLimiter` per
   * route, created at module scope.
   *
   * With `maxPerKey` on the limiter, one caller (session user or API key) can hold only that many slots;
   * the next of theirs gets a 429 with `Retry-After` instead.
   *
   * Rate limiting runs first on purpose, so a rate-limited caller never holds a slot; the price is that
   * a refusal still spends one rate-limit token.
   *
   * `appliesTo` narrows the limit to the requests that are expensive: one that returns false takes no
   * slot and cannot be refused for lack of one (a cheap pre-flight of the same route, say).
   */
  concurrency?: {
    limiter: ConcurrencyLimiter;
    retryAfterSeconds: number;
    appliesTo?: (req: NextRequest) => boolean;
  };
  /**
   * Rewrites the request path before anything records it, for a route whose path carries a secret (the
   * Webhook Secret URL token, ENG-7177). The result is what the log context, every problem response's
   * `instance`, the handler's `instance`, the audit URL and the Sentry report see; the raw path is only
   * in `req`, for the handler to read.
   */
  redactPath?: (pathname: string) => string;
  /**
   * Skip the shared byte-limit and array-budget pre-read of an undeclared body. Only for a route whose
   * handler reads and bounds the body itself and must decide what to answer first: the public webhook
   * route answers an unknown token with 404 whatever the body, and its errors never echo the payload,
   * which the array-budget 400 would (it names the offending path).
   */
  handlerReadsBody?: boolean;
  /**
   * Skip the cross-origin check on writes. Only for an `auth: "none"` route that servers call and that is
   * authenticated by a secret in the request itself (the Webhook Secret URL token): it carries no browser
   * credential for a forged cross-site request to ride on, and its callers send no `Origin`, which the
   * check would refuse. Refused at module load on any other auth mode.
   */
  allowCrossOrigin?: boolean;
  action?: TAuditAction;
  targetType?: TAuditTarget;
  handler: (params: TV3HandlerParams<TV3ParsedInput<S>, TProps>) => MaybePromise<Response>;
};

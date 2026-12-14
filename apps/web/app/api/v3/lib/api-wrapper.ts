import { type NextRequest } from "next/server";
import { z } from "zod";
import { logger } from "@formbricks/logger";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { authenticateRequest } from "@/app/api/v1/auth";
import { reportApiError } from "@/app/lib/api/api-error-reporter";
import {
  type ConcurrencyLimiter,
  type TReleaseSlot,
  releaseWhenBodySettles,
} from "@/app/lib/api/concurrency-limiter";
import { isJsonContentType, isSafeMethod } from "@/app/lib/api/origin-check";
import {
  DEFAULT_REQUEST_BODY_LIMIT_BYTES,
  REQUEST_BODY_READ_DEADLINE_MS,
  RequestBodyTimeoutError,
  RequestBodyTooLargeError,
  discardRequestBody,
  parseFormDataWithLimit,
  readRequestBodyWithLimit,
} from "@/app/lib/api/request-body";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { getApiKeyFromHeaders } from "@/modules/api/lib/api-key-auth";
import { getSession } from "@/modules/auth/lib/session";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { TRateLimitConfig } from "@/modules/core/rate-limit/types/rate-limit";
import { TAuditAction, TAuditTarget } from "@/modules/ee/audit-logs/types/audit-log";
import {
  type TArrayBudget,
  V3_REQUEST_ARRAY_BUDGET,
  arrayBudgetInvalidParam,
  findArrayBudgetViolation,
  findRawArrayBudgetViolation,
} from "./array-budget";
import { buildV3AuditLog, queueV3AuditLog } from "./audit";
import { mapV3ThrownError } from "./errors";
import { BoundedInvalidParams, referenceDetailOf } from "./invalid-params";
import { getCrossOriginRefusal } from "./origin-check";
import {
  type InvalidParam,
  isInvalidParamCode,
  problemBadRequest,
  problemCapacityReached,
  problemConcurrencyLimitReached,
  problemForbidden,
  problemPayloadTooLarge,
  problemTooManyRequests,
  problemUnauthorized,
  problemUnsupportedMediaType,
  withBearerChallenge,
} from "./response";
import type { TV3AuditLog, TV3Authentication } from "./types";

type TV3Schema = z.ZodTypeAny;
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
  /**
   * Admits an API key that holds no workspace grant at all, for a route whose own gate authorizes on
   * something else: the directory metadata routes and `/workspaces`. Without it an organization-only key
   * answers 401 before the route's gate runs. A key whose every grant was dropped as cross-organization
   * (ENG-1749) is not one and stays refused. Never set it on a route that authorizes through
   * `requireV3*WorkspaceAccess`: such a key would reach the route only to be refused there, and every
   * other route would have to be audited again for the widened credential.
   */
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
   * the body read has a deadline (`REQUEST_BODY_READ_DEADLINE_MS`) and a late body is refused with a 400.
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

/** What the input-parsing steps need from the request beyond the request itself. */
type TV3ParseContext = {
  requestId: string;
  instance: string;
  bodyLimitBytes: number;
  arrayBudget: TArrayBudget;
  handlerReadsBody?: boolean;
  /** Aborts a body read that takes too long. Set only while the request holds a concurrency slot. */
  bodyReadSignal?: AbortSignal;
};

function getUnauthenticatedDetail(authMode: TV3AuthMode): string {
  if (authMode === "session") {
    return "Session required";
  }

  if (authMode === "apiKey") {
    return "API key required";
  }

  return "Not authenticated";
}

/** How many unknown keys a 400 will name before it stops enumerating them. */
const MAX_REPORTED_UNKNOWN_KEYS = 20;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Expand a strict object's single unrecognized-keys issue into one param per offending key.
 *
 * Zod reports every unknown key in ONE issue whose path points at the object rather than at any of
 * the keys, so left as-is a caller is told it sent something unsupported without being told what.
 * Bounded, because the key list is caller-controlled and both the response and the log line carry it.
 */
function expandUnrecognizedKeys(issue: z.core.$ZodIssue, fallbackName: string): InvalidParam[] {
  const prefix = issue.path.length > 0 ? `${issue.path.join(".")}.` : "";
  // Read defensively rather than through the `code` narrowing: `error.issues` is typed as the base
  // `$ZodIssue`, which does not discriminate on `code`, so `issue.keys` is not reachable through it
  // even though the runtime value carries it.
  const rawKeys = (issue as { keys?: unknown }).keys;
  const unknownKeys = Array.isArray(rawKeys) ? rawKeys.map(String) : [];

  if (unknownKeys.length === 0) {
    // An empty list would silently drop the issue, leaving a 400 with no `invalid_params` at all.
    return [{ name: fallbackName, reason: issue.message, code: "unsupported_field" }];
  }

  const named = unknownKeys.slice(0, MAX_REPORTED_UNKNOWN_KEYS);
  const params: InvalidParam[] = named.map((key) => ({
    name: `${prefix}${key}`,
    reason: `Unsupported field '${key}'`,
    code: "unsupported_field",
  }));

  if (unknownKeys.length > named.length) {
    params.push({
      name: prefix ? prefix.slice(0, -1) : fallbackName,
      reason: `${unknownKeys.length - named.length} further unsupported fields were not listed`,
      code: "unsupported_field",
    });
  }

  return params;
}

/**
 * Zod issues as `invalid_params`, with the unknown-key expansion the v3 400 contract needs.
 *
 * Exported because `POST /api/v3/responses/validate` reports problems *inside* its payload as a 200
 * body rather than a 400, and those params have to be the ones the real write would have produced —
 * a second formatter would let the dry run describe the same rejection differently.
 *
 * Bounded to `V3_INVALID_PARAMS_MAX` entries plus a summary: the issue list is caller-shaped (one per
 * offending array element, one per unknown key), so an unbounded list is a response amplifier.
 */
export function formatZodIssues(error: z.ZodError, fallbackName: string): InvalidParam[] {
  const invalidParams = new BoundedInvalidParams();

  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      // Pushed one by one so the cap counts keys, not issues; the expansion is itself bounded.
      for (const param of expandUnrecognizedKeys(issue, fallbackName)) {
        invalidParams.push(() => param);
      }
      continue;
    }

    invalidParams.push(() => {
      const params = "params" in issue && isPlainObject(issue.params) ? issue.params : {};
      const code = isInvalidParamCode(params.code) ? params.code : undefined;

      return {
        name: issue.path.length > 0 ? issue.path.join(".") : fallbackName,
        reason: issue.message,
        ...(code ? { code } : {}),
        ...referenceDetailOf(params),
      };
    });
  }

  return invalidParams.report(fallbackName, "request");
}

type TV3InputParseFailure = {
  ok: false;
  response: Response;
  detail: string;
  invalidParams: InvalidParam[];
};

function searchParamsToObject(searchParams: URLSearchParams): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};

  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    query[key] = values.length > 1 ? values : (values[0] ?? "");
  }

  return query;
}

function getRateLimitIdentifier(authentication: TV3Authentication): string | null {
  if (!authentication) {
    return null;
  }

  if ("user" in authentication && authentication.user?.id) {
    return authentication.user.id;
  }

  if ("apiKeyId" in authentication) {
    return authentication.apiKeyId;
  }

  return null;
}

function isPromiseLike<T>(value: unknown): value is Promise<T> {
  return typeof value === "object" && value !== null && "then" in value;
}

async function getRouteParams<TProps>(props: TProps): Promise<Record<string, unknown>> {
  if (!props || typeof props !== "object" || !("params" in props)) {
    return {};
  }

  const params = (props as { params?: unknown }).params;
  if (!params) {
    return {};
  }

  const resolvedParams = isPromiseLike<Record<string, unknown>>(params) ? await params : params;
  return typeof resolvedParams === "object" && resolvedParams !== null
    ? (resolvedParams as Record<string, unknown>)
    : {};
}

async function authenticateV3Request(
  req: NextRequest,
  authMode: TV3AuthMode,
  allowOrganizationOnlyApiKey: boolean
): Promise<TV3Authentication> {
  if (authMode === "none") {
    return null;
  }

  // The opt-in is only ever for a key that is truly organization-only: one that held workspace grants
  // before the cross-organization filter is not, and a route that opts in may hand it to a workspace gate.
  const options = allowOrganizationOnlyApiKey
    ? { allowOrganizationOnlyApiKey: true, requireNoWorkspaceGrants: true }
    : { allowOrganizationOnlyApiKey: false };

  if (authMode === "both" && getApiKeyFromHeaders(req.headers)) {
    return await authenticateRequest(req, options);
  }

  if (authMode === "session" || authMode === "both") {
    const session = await getSession();
    if (session?.user?.id) {
      return session;
    }

    if (authMode === "session") {
      return null;
    }
  }

  if (authMode === "apiKey" || authMode === "both") {
    return await authenticateRequest(req, options);
  }

  return null;
}

function invalidBodyFailure(
  invalidParams: InvalidParam[],
  requestId: string,
  instance: string
): TV3InputParseFailure {
  return {
    ok: false,
    detail: "Invalid request body",
    invalidParams,
    response: problemBadRequest(requestId, "Invalid request body", {
      instance,
      invalid_params: invalidParams,
    }),
  };
}

function bodyTimeoutFailure(requestId: string, instance: string): TV3InputParseFailure {
  return invalidBodyFailure(
    [
      {
        name: "body",
        reason: `The request body was not received within ${REQUEST_BODY_READ_DEADLINE_MS / 1000} seconds`,
      },
    ],
    requestId,
    instance
  );
}

function bodyTooLargeFailure(
  error: RequestBodyTooLargeError,
  requestId: string,
  instance: string
): TV3InputParseFailure {
  return {
    ok: false,
    detail: error.message,
    invalidParams: [],
    response: problemPayloadTooLarge(requestId, error.message, instance),
  };
}

/**
 * The array budget, checked before any schema sees the body: an oversized array would otherwise cost
 * one Zod issue per element (ENG-3384), and this covers arrays a schema types as `unknown` or
 * `z.record` too. `readV3JsonBody` already held the raw text to the same budget, so this walk is the
 * second line: it sees the parsed value, which drops a repeated key's earlier values.
 */
function arrayBudgetFailure(
  bodyData: unknown,
  { requestId, instance, arrayBudget }: TV3ParseContext
): TV3InputParseFailure | null {
  const violation = findArrayBudgetViolation(bodyData, arrayBudget);
  return violation
    ? invalidBodyFailure([arrayBudgetInvalidParam(violation, "body", arrayBudget)], requestId, instance)
    : null;
}

type TV3JsonBodyRead =
  | { kind: "parsed"; data: unknown }
  | { kind: "malformed" }
  | { kind: "refused"; failure: TV3InputParseFailure };

/**
 * Read the body within the byte limit and hold it to the array budget on its raw text, before
 * `JSON.parse` builds a single object. Parsing is where a hostile body costs memory — 15.5 MiB of
 * `[[[…]]]` is ~470 MB of arrays — so on a route that takes bodies that large the budget has to hold
 * before the parse, not after it (ENG-3653).
 */
async function readV3JsonBody(
  req: Request,
  { requestId, instance, bodyLimitBytes, arrayBudget, bodyReadSignal }: TV3ParseContext
): Promise<TV3JsonBodyRead> {
  let text: string;
  try {
    text = await readRequestBodyWithLimit(req, bodyLimitBytes, bodyReadSignal);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return { kind: "refused", failure: bodyTooLargeFailure(error, requestId, instance) };
    }
    return error instanceof RequestBodyTimeoutError
      ? { kind: "refused", failure: bodyTimeoutFailure(requestId, instance) }
      : { kind: "malformed" };
  }

  const violation = findRawArrayBudgetViolation(text, arrayBudget);
  if (violation) {
    return {
      kind: "refused",
      failure: invalidBodyFailure(
        [arrayBudgetInvalidParam(violation, "body", arrayBudget)],
        requestId,
        instance
      ),
    };
  }

  try {
    return { kind: "parsed", data: JSON.parse(text) as unknown };
  } catch {
    return { kind: "malformed" };
  }
}

/** The body step of `parseV3Input`: read within the byte limit, check the array budget, then parse. */
async function parseV3Body(
  req: NextRequest,
  schema: TV3Schema,
  context: TV3ParseContext
): Promise<{ ok: true; body: unknown } | TV3InputParseFailure> {
  const { requestId, instance } = context;
  const read = await readV3JsonBody(req, context);
  if (read.kind === "refused") {
    return read.failure;
  }
  if (read.kind === "malformed") {
    return invalidBodyFailure(
      [{ name: "body", reason: "Malformed JSON input, please check your request body" }],
      requestId,
      instance
    );
  }

  const bodyData = read.data;
  const budgetFailure = arrayBudgetFailure(bodyData, context);
  if (budgetFailure) {
    return budgetFailure;
  }

  const bodyResult = schema.safeParse(bodyData);
  if (!bodyResult.success) {
    return invalidBodyFailure(formatZodIssues(bodyResult.error, "body"), requestId, instance);
  }

  return { ok: true, body: bodyResult.data };
}

/**
 * The same byte limit and array budget for a route that declares no body schema but hands `req` to a
 * handler that reads it — the workflows family delegates its bodies to `packages/workflows`, whose
 * reader buffers the whole body before it measures it and answers 400 rather than 413. The checks run
 * on a clone so the handler's own stream stays intact; a body that is not JSON is left to the handler,
 * which owns that error. A refused body is never read again, so both branches of the clone are
 * cancelled: the source is cancelled only once both are, and a client may keep the body open (ENG-6948).
 */
async function preflightUndeclaredBody(
  req: NextRequest,
  context: TV3ParseContext
): Promise<TV3InputParseFailure | null> {
  if (req.method === "GET" || req.method === "HEAD" || req.body === null) {
    return null;
  }

  const clone = req.clone();
  const read = await readV3JsonBody(clone, context);
  if (read.kind === "malformed") {
    return null;
  }

  const failure = read.kind === "refused" ? read.failure : arrayBudgetFailure(read.data, context);
  if (failure) {
    // The clone's branch matters when Content-Length refused it unread; otherwise its read already
    // settled it.
    discardRequestBody(clone.body);
    discardRequestBody(req.body);
  }
  return failure;
}

const MULTIPART_FORM_DATA = "multipart/form-data";

/** The media type of a `Content-Type` header, without its parameters (the multipart boundary). */
const mediaTypeOf = (contentType: string | null): string =>
  (contentType ?? "").split(";")[0].trim().toLowerCase();

/**
 * The form step of `parseV3Input`, for a route that takes `multipart/form-data`: the media type first
 * (415), then the body read within the byte limit (413) and parsed (400), then the schema (400).
 *
 * The fields reach the schema by name, built with `Object.fromEntries` so a field called `__proto__`
 * stays an ordinary key. A repeated name is an array, which a schema expecting one value refuses.
 */
async function parseV3FormData(
  req: NextRequest,
  schema: TV3Schema,
  { requestId, instance, bodyLimitBytes, bodyReadSignal }: TV3ParseContext
): Promise<{ ok: true; formData: unknown } | TV3InputParseFailure> {
  if (mediaTypeOf(req.headers.get("content-type")) !== MULTIPART_FORM_DATA) {
    const detail = `The request body must be ${MULTIPART_FORM_DATA}`;
    return {
      ok: false,
      detail,
      invalidParams: [],
      response: problemUnsupportedMediaType(requestId, detail, {
        instance,
        acceptPost: MULTIPART_FORM_DATA,
      }),
    };
  }

  let form: FormData;
  try {
    form = await parseFormDataWithLimit(req, bodyLimitBytes, bodyReadSignal);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return bodyTooLargeFailure(error, requestId, instance);
    }
    if (error instanceof RequestBodyTimeoutError) {
      return bodyTimeoutFailure(requestId, instance);
    }
    return invalidBodyFailure(
      [{ name: "body", reason: `Malformed ${MULTIPART_FORM_DATA} body` }],
      requestId,
      instance
    );
  }

  const fields = Object.fromEntries(
    [...new Set(form.keys())].map((name) => {
      const values = form.getAll(name);
      return [name, values.length === 1 ? values[0] : values];
    })
  );
  const result = schema.safeParse(fields);
  if (!result.success) {
    return invalidBodyFailure(formatZodIssues(result.error, "body"), requestId, instance);
  }

  return { ok: true, formData: result.data };
}

async function parseV3Input<S extends TV3Schemas | undefined, TProps>(
  req: NextRequest,
  props: TProps,
  schemas: S | undefined,
  context: TV3ParseContext
): Promise<{ ok: true; parsedInput: TV3ParsedInput<S> } | TV3InputParseFailure> {
  const { requestId, instance } = context;
  const parsedInput = {} as TV3ParsedInput<S>;

  if (schemas?.formData) {
    const formResult = await parseV3FormData(req, schemas.formData, context);
    if (!formResult.ok) {
      return formResult;
    }

    parsedInput.formData = formResult.formData;
  } else if (schemas?.body) {
    const bodyResult = await parseV3Body(req, schemas.body, context);
    if (!bodyResult.ok) {
      return bodyResult;
    }

    parsedInput.body = bodyResult.body;
  } else if (!context.handlerReadsBody) {
    const preflightFailure = await preflightUndeclaredBody(req, context);
    if (preflightFailure) {
      return preflightFailure;
    }
  }

  if (schemas?.query) {
    const queryResult = schemas.query.safeParse(searchParamsToObject(req.nextUrl.searchParams));
    if (!queryResult.success) {
      const invalidParams = formatZodIssues(queryResult.error, "query");
      return {
        ok: false,
        detail: "Invalid query parameters",
        invalidParams,
        response: problemBadRequest(requestId, "Invalid query parameters", {
          instance,
          invalid_params: invalidParams,
        }),
      };
    }

    parsedInput.query = queryResult.data;
  }

  if (schemas?.params) {
    const paramsResult = schemas.params.safeParse(await getRouteParams(props));
    if (!paramsResult.success) {
      const invalidParams = formatZodIssues(paramsResult.error, "params");
      return {
        ok: false,
        detail: "Invalid route parameters",
        invalidParams,
        response: problemBadRequest(requestId, "Invalid route parameters", {
          instance,
          invalid_params: invalidParams,
        }),
      };
    }

    parsedInput.params = paramsResult.data;
  }

  return { ok: true, parsedInput };
}

function ensureRequestIdHeader(response: Response, requestId: string): Response {
  if (response.headers.get("X-Request-Id")) {
    return response;
  }

  const headers = new Headers(response.headers);
  headers.set("X-Request-Id", requestId);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Whether this request carries an ambient credential and so needs the cross-origin check: a session
 * cookie, or nothing at all on a pre-login (`auth: "none"`) route. API-key requests carry no ambient
 * credential, so a forged cross-site request has nothing to ride on.
 */
function carriesAmbientCredential(authMode: TV3AuthMode, authentication: TV3Authentication): boolean {
  if (authMode === "none") return true;
  return Boolean(authentication && "user" in authentication);
}

/** A 403 for a cross-origin request that carries the browser's credentials; null for any other request. */
function refuseCrossOriginOrContinue(params: {
  req: NextRequest;
  authMode: TV3AuthMode;
  authentication: TV3Authentication;
  requestId: string;
  instance?: string;
  log: ReturnType<typeof logger.withContext>;
}): Response | null {
  const { req, authMode, authentication, requestId, instance, log } = params;
  if (!carriesAmbientCredential(authMode, authentication)) return null;

  const refusal = getCrossOriginRefusal(req);
  if (!refusal) return null;

  log.warn(
    { reason: refusal, secFetchSite: req.headers.get("sec-fetch-site"), origin: req.headers.get("origin") },
    "V3 API refused a cross-origin request"
  );
  return problemForbidden(requestId, "Cross-origin requests are not allowed.", instance);
}

/**
 * A session-authenticated route that declares a JSON body must receive JSON (ENG-3380): a cross-site form
 * can post `text/plain` without a preflight, and the body parser would read that text as JSON anyway.
 * API-key callers are exempt, as they are from the origin check.
 */
function refuseNonJsonSessionBody(
  req: NextRequest,
  authentication: TV3Authentication,
  schemas: TV3Schemas | undefined,
  { requestId, instance }: { requestId: string; instance?: string }
): Response | null {
  if (!authentication || !("user" in authentication)) return null;
  if (isSafeMethod(req.method) || !schemas?.body || isJsonContentType(req.headers.get("content-type"))) {
    return null;
  }

  const detail = "The request body must be application/json";
  return problemUnsupportedMediaType(requestId, detail, { instance, acceptPost: "application/json" });
}

async function authenticateV3RequestOrRespond(
  req: NextRequest,
  authMode: TV3AuthMode,
  allowOrganizationOnlyApiKey: boolean,
  requestId: string,
  instance: string
): Promise<
  { authentication: TV3Authentication; response: null } | { authentication: null; response: Response }
> {
  const authentication = await authenticateV3Request(req, authMode, allowOrganizationOnlyApiKey);

  if (!authentication && authMode !== "none") {
    const unauthorized = problemUnauthorized(requestId, getUnauthenticatedDetail(authMode), instance);
    return {
      authentication: null,
      // RFC 9110 §15.5.2 wants a challenge *applicable to the target resource*. A "session" route accepts
      // no HTTP authentication scheme at all — cookies are not one — so there is none to send, and
      // advertising Bearer would tell a caller to try a credential this route never consults (see the
      // `authMode === "session"` early return above). The other modes do accept `Authorization: Bearer`.
      response: authMode === "session" ? unauthorized : withBearerChallenge(unauthorized),
    };
  }

  return {
    authentication,
    response: null,
  };
}

/**
 * The bucket a route charges unless it names its own: the dashboard's `/api/internal` surface gets one
 * sized for page loads and refetches, so it never spends a user's public API budget (ADR 0059: the
 * directory is the declaration). Under a `basePath` deployment the request URL keeps the prefix (see
 * `reportServerError`), so the first `/api/` segment decides, wherever it sits: a later one, say inside a
 * catch-all's path, can't move a request into the larger bucket.
 */
export const getDefaultRateLimitConfig = (pathname: string): TRateLimitConfig => {
  const api = pathname.indexOf("/api/");
  return api !== -1 && pathname.startsWith("/api/internal/", api)
    ? rateLimitConfigs.api.internal
    : rateLimitConfigs.api.v3;
};

async function applyV3RateLimitOrRespond(params: {
  authentication: TV3Authentication;
  enabled: boolean;
  config: TRateLimitConfig;
  requestId: string;
  log: ReturnType<typeof logger.withContext>;
}): Promise<Response | null> {
  const { authentication, enabled, config, requestId, log } = params;
  if (!enabled) {
    return null;
  }

  const identifier = getRateLimitIdentifier(authentication);
  if (!identifier) {
    return null;
  }

  try {
    await applyRateLimit(config, identifier);
  } catch (error) {
    log.warn({ err: error, statusCode: 429 }, "V3 API rate limit exceeded");
    return problemTooManyRequests(
      requestId,
      error instanceof Error ? error.message : "Rate limit exceeded",
      error instanceof TooManyRequestsError ? error.retryAfter : undefined
    );
  }

  return null;
}

/**
 * Report a 5xx to the logs and to Sentry, through the same reporter v1 already uses.
 *
 * There was no error reporting under `app/api/v3` at all before this — the surface MCP agents and the
 * SDK consume was the one with no signal when it broke. `reportApiError` is reused rather than calling
 * `Sentry.captureException` here: it already owns the gating (`SENTRY_DSN && IS_PRODUCTION`), the
 * correlation id, the safe error serialization, and the rule that a reporter failure can never affect
 * the response.
 *
 * Called on both exits, because a v3 500 usually is not thrown. Operations return a problem response
 * rather than throwing — they have to, since the MCP server calls them directly with no wrapper — so
 * reporting only from the `catch` would miss almost every real failure. The thrown path additionally
 * passes the original error, which is what gives Sentry a stack rather than a synthetic one.
 *
 * `apiVersion` is passed explicitly instead of being derived from the path: under a `basePath`
 * deployment the request URL is prefixed, and the reporter's own matcher would fall back to "unknown".
 *
 * 503 is excluded. In v3 it is a deployment state, not a fault: `problemServiceUnavailable` means "this
 * capability is not enabled here", and a transient outage is a 502 (`response.ts`), which still reports.
 * So every 503 is an operator configuration answer — a self-hoster with a Sentry DSN and no Hub or AI
 * key would otherwise raise an `error`-level event on every such request, forever, for a deployment
 * that is behaving exactly as configured. Downgrading instead of skipping is not an option worth taking:
 * `buildSentryCaptureContext` hardcodes `level: "error"` for v1 and v2 as well, so a severity knob
 * belongs to the shared reporter, not to this wrapper. Nothing is lost locally either — the Hub paths
 * that produce most 503s already log at `warn` with a hint in `@/modules/hub/service`.
 */
const reportServerError = (
  req: Pick<Request, "method" | "url" | "headers">,
  response: Response,
  error?: unknown
): void => {
  if (response.status < 500 || response.status === 503) {
    return;
  }

  try {
    reportApiError({ request: req, status: response.status, error, apiVersion: "v3" });
  } catch {
    // `reportApiError` already swallows its own failures, so this should be unreachable — but it is
    // called on the success return path, where an escaping throw would be caught by the wrapper's own
    // `catch` and rewrite the handler's status. A 502 becoming a 500 because Sentry hiccuped is the
    // exact class of thing observability must not do.
  }
};

/**
 * The answer to a request the route's concurrency limit turned away. Over the caller's own share it is
 * the caller sending too many (429); with every slot on the process taken it is this server being busy
 * (503 `capacity_reached`). Both carry `Retry-After`.
 */
function refuseOverConcurrency(
  reason: "capacity" | "per_key",
  concurrency: NonNullable<TWithV3ApiWrapperParams<undefined>["concurrency"]>,
  {
    requestId,
    instance,
    log,
  }: { requestId: string; instance: string; log: ReturnType<typeof logger.withContext> }
): Response {
  if (reason === "per_key") {
    log.warn(
      { statusCode: 429, maxPerKey: concurrency.limiter.maxPerKey },
      "V3 API caller is at its concurrency limit for this route"
    );
    return problemConcurrencyLimitReached(requestId, concurrency.retryAfterSeconds, instance);
  }

  log.warn(
    { statusCode: 503, maxInFlight: concurrency.limiter.maxInFlight },
    "V3 API route is at its concurrency limit"
  );
  return problemCapacityReached(requestId, concurrency.retryAfterSeconds, instance);
}

type TConcurrencyConfig = NonNullable<TWithV3ApiWrapperParams<undefined>["concurrency"]>;

type TSlotAcquisition = { refusal: Response } | { release: TReleaseSlot | undefined };

/**
 * Takes a concurrency slot when the route has a limit that applies to this request. Either a refusal
 * to return as-is, or the release for the slot held (undefined when the route takes none).
 */
function acquireConcurrencySlot(
  req: NextRequest,
  authentication: TV3Authentication,
  concurrency: TConcurrencyConfig | undefined,
  refusalContext: Parameters<typeof refuseOverConcurrency>[2]
): TSlotAcquisition {
  if (!concurrency || !(concurrency.appliesTo?.(req) ?? true)) {
    return { release: undefined };
  }

  const slot = concurrency.limiter.tryAcquire(getRateLimitIdentifier(authentication) ?? undefined);
  if (!slot.ok) {
    return { refusal: refuseOverConcurrency(slot.reason, concurrency, refusalContext) };
  }

  return { release: slot.release };
}

/** Marks the audit entry for the outcome of the handler: a success, or the request id as the event id. */
const recordAuditOutcome = (auditLog: TV3AuditLog | undefined, response: Response, requestId: string) => {
  if (!auditLog) {
    return;
  }

  if (response.ok) {
    auditLog.status = "success";
  } else {
    auditLog.eventId = requestId;
  }
};

export const withV3ApiWrapper = <S extends TV3Schemas | undefined, TProps = unknown>(
  params: TWithV3ApiWrapperParams<S, TProps>
): ((req: NextRequest, props: TProps) => Promise<Response>) => {
  const {
    auth = "both",
    schemas,
    rateLimit = true,
    customRateLimitConfig,
    bodyLimitBytes = DEFAULT_REQUEST_BODY_LIMIT_BYTES,
    arrayBudget = V3_REQUEST_ARRAY_BUDGET,
    concurrency,
    handler,
    action,
    targetType,
    redactPath,
    handlerReadsBody,
    allowCrossOrigin = false,
    allowOrganizationOnlyApiKey = false,
  } = params;

  // A misconfigured limit is a programming error in the route module, so fail when the module loads
  // rather than on the first request: NaN or a fraction would make every body "too large", and a zero
  // or negative limit would refuse every request with a body.
  if (!Number.isSafeInteger(bodyLimitBytes) || bodyLimitBytes <= 0) {
    throw new Error(`withV3ApiWrapper: bodyLimitBytes must be a positive integer, got ${bodyLimitBytes}`);
  }

  for (const [name, limit] of Object.entries(arrayBudget)) {
    if (!Number.isSafeInteger(limit) || limit <= 0) {
      throw new Error(`withV3ApiWrapper: arrayBudget.${name} must be a positive integer, got ${limit}`);
    }
  }

  if (allowCrossOrigin && auth !== "none") {
    throw new Error(
      'withV3ApiWrapper: allowCrossOrigin is only for auth: "none" routes with their own secret'
    );
  }

  if (schemas?.body && schemas.formData) {
    throw new Error("withV3ApiWrapper: declare either a body or a formData schema, not both");
  }

  if (
    concurrency &&
    (!Number.isSafeInteger(concurrency.retryAfterSeconds) || concurrency.retryAfterSeconds <= 0)
  ) {
    throw new Error(
      `withV3ApiWrapper: concurrency.retryAfterSeconds must be a positive integer, got ${concurrency.retryAfterSeconds}`
    );
  }

  return async (req: NextRequest, props: TProps): Promise<Response> => {
    const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
    const instance = redactPath ? redactPath(req.nextUrl.pathname) : req.nextUrl.pathname;
    // What the audit log and the error reporter record of the request: its URL, redacted like `instance`.
    const recordedRequest = redactPath
      ? { method: req.method, headers: req.headers, url: redactPath(req.url) }
      : req;
    const log = logger.withContext({
      requestId,
      method: req.method,
      path: instance,
    });
    let auditLog: TV3AuditLog | undefined;
    // Set while this request holds a concurrency slot. Every exit releases it in `finally`, except a
    // response with a body, which takes it over (see `releaseWhenBodySettles`).
    let releaseSlot: TReleaseSlot | undefined;

    try {
      const authResult = await authenticateV3RequestOrRespond(
        req,
        auth,
        allowOrganizationOnlyApiKey,
        requestId,
        instance
      );
      if (authResult.response) {
        log.warn(
          { statusCode: authResult.response.status, detail: getUnauthenticatedDetail(auth) },
          "V3 API authentication failed"
        );
        return authResult.response;
      }

      // The cross-origin check runs before rate limiting, so a forged request spends nothing, and after
      // authentication, because whether it applies depends on how the caller authenticated
      // (see `origin-check.ts`).
      const guardResponse =
        (allowCrossOrigin
          ? null
          : refuseCrossOriginOrContinue({
              req,
              authMode: auth,
              authentication: authResult.authentication,
              requestId,
              instance,
              log,
            })) ??
        refuseNonJsonSessionBody(req, authResult.authentication, schemas, { requestId, instance }) ??
        (await applyV3RateLimitOrRespond({
          authentication: authResult.authentication,
          enabled: rateLimit,
          config: customRateLimitConfig ?? getDefaultRateLimitConfig(instance),
          requestId,
          log,
        }));
      if (guardResponse) {
        return guardResponse;
      }

      // Taken before the body is read, because the slot is what bounds how much one caller holds on this
      // pod: after the read, a caller could buffer a full body per request before its first refusal
      // (ENG-8055). It depends only on the authenticated identity and the URL, both known by now. Every
      // exit below releases it in `finally`, a parse failure included. While the slot is held the body
      // read has a deadline, so a client trickling bytes cannot pin it.
      const acquisition = acquireConcurrencySlot(req, authResult.authentication, concurrency, {
        requestId,
        instance,
        log,
      });
      if ("refusal" in acquisition) {
        return acquisition.refusal;
      }
      releaseSlot = acquisition.release;

      const parsedInputResult = await parseV3Input(req, props, schemas, {
        requestId,
        instance,
        bodyLimitBytes,
        arrayBudget,
        handlerReadsBody,
        bodyReadSignal: releaseSlot ? AbortSignal.timeout(REQUEST_BODY_READ_DEADLINE_MS) : undefined,
      });
      if (!parsedInputResult.ok) {
        // The count and the first few names, never the array: it is as long as the caller made it,
        // and a `reason` can echo caller input (ENG-3384).
        log.warn(
          {
            statusCode: parsedInputResult.response.status,
            detail: parsedInputResult.detail,
            invalidParamCount: parsedInputResult.invalidParams.length,
            invalidParamNames: parsedInputResult.invalidParams.slice(0, 5).map((param) => param.name),
          },
          "V3 API request validation failed"
        );
        return parsedInputResult.response;
      }

      // Built after authentication, rate limiting and parsing on purpose (ENG-2872). A 401 has no actor
      // to attribute — and an unauthenticated caller could fill the audit store one row per bad key; a
      // 429 is already logged by the limiter; a 400 is a malformed request, not an authorization event.
      // The rejection a reviewer wants — the 403 an authenticated caller gets for someone else's
      // resource — is raised by the operation below and is audited as a failure. MCP's permission gate
      // audits its own refusals in `registerMcpTool`. A pre-login route that names an audit action is
      // audited with no actor: what it changes (an account, through a link's token) is worth a record. Its
      // operation charges an IP budget and skips the entry when that refuses, so the budget bounds the rows.
      auditLog = buildV3AuditLog(
        authResult.authentication,
        action,
        targetType,
        recordedRequest.url,
        auth === "none"
      );

      const execute = () =>
        handler({
          req,
          props,
          authentication: authResult.authentication,
          auditLog,
          parsedInput: parsedInputResult.parsedInput,
          requestId,
          instance,
        });
      const response = authResult.authentication
        ? await withAuthorizationSurface("api_v3", execute)
        : await execute();

      recordAuditOutcome(auditLog, response, requestId);

      await queueV3AuditLog(auditLog, requestId, log);
      reportServerError(recordedRequest, response);
      const finalResponse = ensureRequestIdHeader(response, requestId);

      if (!releaseSlot) {
        return finalResponse;
      }

      // From here the response body owns the slot, given back when it settles or the client leaves.
      // Handed over only once `releaseWhenBodySettles` has wrapped the body: if that throws, `finally`
      // still holds the slot to give back.
      const settling = releaseWhenBodySettles(finalResponse, releaseSlot, req.signal);
      releaseSlot = undefined;
      return settling;
    } catch (error) {
      if (auditLog) {
        auditLog.eventId = requestId;
        await queueV3AuditLog(auditLog, requestId, log);
      }
      // Defence in depth. Operations map their own throws and return a problem response — they have to,
      // because the MCP tools call them directly, without this wrapper. Anything reaching here escaped
      // that, so it is mapped by the same rules rather than being flattened into a blanket 500.
      const mapped = mapV3ThrownError(error, { log, requestId, instance });
      reportServerError(recordedRequest, mapped, error);
      return ensureRequestIdHeader(mapped, requestId);
    } finally {
      releaseSlot?.();
    }
  };
};

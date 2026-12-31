import { type NextRequest } from "next/server";
import { logger } from "@formbricks/logger";
import { reportApiError } from "@/app/lib/api/api-error-reporter";
import { type TReleaseSlot, releaseWhenBodySettles } from "@/app/lib/api/concurrency-limiter";
import { DEFAULT_REQUEST_BODY_LIMIT_BYTES, REQUEST_BODY_READ_DEADLINE_MS } from "@/app/lib/api/request-body";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { runWithRequestScope } from "@/lib/request-scope";
import { getRequestPathname } from "@/lib/request-scope/path";
import {
  acquireConcurrencySlot,
  applyV3RateLimitOrRespond,
  authenticateV3RequestOrRespond,
  getDefaultRateLimitConfig,
  getUnauthenticatedDetail,
  refuseCrossOriginOrContinue,
  refuseNonJsonSessionBody,
} from "./api-wrapper-access";
import { parseV3Input } from "./api-wrapper-input";
import { type TV3Schemas, type TWithV3ApiWrapperParams } from "./api-wrapper-types";
import { V3_REQUEST_ARRAY_BUDGET } from "./array-budget";
import { buildV3AuditLog, queueV3AuditLog } from "./audit";
import { mapV3ThrownError } from "./errors";
import { type TV3AuditLog } from "./types";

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
    allowKnowledgeGraphOnlyApiKey = false,
    allowOrganizationOnlyApiKey = false,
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

  if (allowKnowledgeGraphOnlyApiKey && auth !== "apiKey" && auth !== "both") {
    throw new Error("withV3ApiWrapper: graph-only keys require apiKey or both authentication");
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

  const handleRequest = async (req: NextRequest, props: TProps): Promise<Response> => {
    const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
    const instance = redactPath ? redactPath(getRequestPathname(req)) : getRequestPathname(req);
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
        requestId,
        instance,
        allowKnowledgeGraphOnlyApiKey,
        allowOrganizationOnlyApiKey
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

      // Acquire before reading so the slot bounds buffered request bytes as well as handler work.
      // Every exit releases it in `finally`; the deadline prevents a stalled upload pinning a slot.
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

  return (req: NextRequest, props: TProps): Promise<Response> =>
    runWithRequestScope({ headers: req.headers }, () => handleRequest(req, props));
};
export type {
  TV3AuthMode,
  TV3Schemas,
  TV3ParsedInput,
  TV3HandlerParams,
  TWithV3ApiWrapperParams,
} from "./api-wrapper-types";
export { formatZodIssues } from "./api-wrapper-input";
export { getDefaultRateLimitConfig } from "./api-wrapper-access";

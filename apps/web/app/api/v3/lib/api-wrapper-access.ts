import { type NextRequest } from "next/server";
import { logger } from "@formbricks/logger";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { authenticateRequest } from "@/app/api/v1/auth";
import { type TReleaseSlot } from "@/app/lib/api/concurrency-limiter";
import { isJsonContentType, isSafeMethod } from "@/app/lib/api/origin-check";
import { loggableError } from "@/lib/utils/loggable-error";
import { getApiKeyFromHeaders } from "@/modules/api/lib/api-key-auth";
import { getSession } from "@/modules/auth/lib/session";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { type TRateLimitConfig } from "@/modules/core/rate-limit/types/rate-limit";
import { type TV3AuthMode, type TV3Schemas, type TWithV3ApiWrapperParams } from "./api-wrapper-types";
import { getCrossOriginRefusal } from "./origin-check";
import {
  problemCapacityReached,
  problemConcurrencyLimitReached,
  problemForbidden,
  problemTooManyRequests,
  problemUnauthorized,
  problemUnsupportedMediaType,
  withBearerChallenge,
} from "./response";
import { type TV3Authentication } from "./types";

export function getUnauthenticatedDetail(authMode: TV3AuthMode): string {
  if (authMode === "session") {
    return "Session required";
  }

  if (authMode === "apiKey") {
    return "API key required";
  }

  return "Not authenticated";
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

async function authenticateV3Request(
  req: NextRequest,
  authMode: TV3AuthMode,
  allowKnowledgeGraphOnlyApiKey: boolean,
  allowOrganizationOnlyApiKey: boolean
): Promise<TV3Authentication> {
  const authenticateApiKey = () =>
    authenticateRequest(req, {
      allowOrganizationOnlyApiKey,
      ...(allowKnowledgeGraphOnlyApiKey ? { allowKnowledgeGraphOnlyApiKey: true } : {}),
      ...(allowKnowledgeGraphOnlyApiKey || allowOrganizationOnlyApiKey
        ? { requireNoWorkspaceGrants: true }
        : {}),
    });
  if (authMode === "none") {
    return null;
  }

  if (authMode === "both" && getApiKeyFromHeaders(req.headers)) {
    return await authenticateApiKey();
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
    return await authenticateApiKey();
  }

  return null;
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
export function refuseCrossOriginOrContinue(params: {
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
export function refuseNonJsonSessionBody(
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

export async function authenticateV3RequestOrRespond(
  req: NextRequest,
  authMode: TV3AuthMode,
  requestId: string,
  instance: string,
  allowKnowledgeGraphOnlyApiKey: boolean,
  allowOrganizationOnlyApiKey: boolean
): Promise<
  { authentication: TV3Authentication; response: null } | { authentication: null; response: Response }
> {
  const authentication = await authenticateV3Request(
    req,
    authMode,
    allowKnowledgeGraphOnlyApiKey,
    allowOrganizationOnlyApiKey
  );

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

export async function applyV3RateLimitOrRespond(params: {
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
    log.warn({ err: loggableError(error), statusCode: 429 }, "V3 API rate limit exceeded");
    return problemTooManyRequests(
      requestId,
      error instanceof Error ? error.message : "Rate limit exceeded",
      error instanceof TooManyRequestsError ? error.retryAfter : undefined
    );
  }

  return null;
}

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
export function acquireConcurrencySlot(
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

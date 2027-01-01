import "server-only";
import { logger } from "@formbricks/logger";
import { SETUP_TOKEN_INVALID_ERROR_CODE } from "@formbricks/types/errors";
import type { TRequestMeta } from "@/app/api/internal/lib/types";
import { applyIPRateLimitOrRespond } from "@/app/api/v3/lib/operation-rate-limit";
import { noContentResponse, problemUnprocessableContent } from "@/app/api/v3/lib/response";
import { getIsFreshInstance } from "@/lib/instance/service";
import { getRequestCookies } from "@/lib/request-scope";
import {
  SETUP_PROOF_COOKIE_NAME,
  SETUP_PROOF_COOKIE_OPTIONS,
  exchangeSetupTokenForProof,
} from "@/modules/auth/lib/setup-authorization";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { TSetupTokenVerificationBody } from "../schemas";

/**
 * `POST /api/internal/setup-token-verifications`: exchange the setup token for the setup proof cookie, which
 * lets this browser create the first administrator by email or SSO. Charged to the client's IP, fail-closed.
 *
 * Entering the token does not use it up, so an abandoned or failed SSO attempt can start over. A wrong token
 * and an instance that is already set up answer alike: a right token is worth nothing there.
 */
export async function verifySetupTokenOperation({
  body,
  ...context
}: TRequestMeta & { body: TSetupTokenVerificationBody }): Promise<Response> {
  const { requestId, instance } = context;
  const limited = await applyIPRateLimitOrRespond(rateLimitConfigs.auth.setupToken, context);
  if (limited) return limited;

  const proof = (await getIsFreshInstance()) ? await exchangeSetupTokenForProof(body.token) : null;
  if (!proof) {
    // So the operator of an exposed instance can see guessing. Never with the token.
    logger.warn(
      { layer: "setup-token-route", reason: SETUP_TOKEN_INVALID_ERROR_CODE },
      "Refused a setup token"
    );
    return problemUnprocessableContent(requestId, SETUP_TOKEN_INVALID_ERROR_CODE, {
      instance,
      details: { reason: SETUP_TOKEN_INVALID_ERROR_CODE },
    });
  }

  (await getRequestCookies()).set(SETUP_PROOF_COOKIE_NAME, proof, SETUP_PROOF_COOKIE_OPTIONS);
  return noContentResponse({ requestId });
}

import type { OAuthReq } from "@boxyhq/saml-jackson";
import { responses } from "@/app/lib/api/response";
import { getRequestSearchParams } from "@/lib/request-scope/path";
import jackson from "@/modules/ee/auth/saml/lib/jackson";
import { getIsSamlSsoEnabled } from "@/modules/ee/license-check/lib/utils";

export const GET = async (req: Request) => {
  const jacksonInstance = await jackson();
  if (!jacksonInstance) {
    return responses.forbiddenResponse("SAML SSO is not enabled in your Formbricks license");
  }
  const { oauthController } = jacksonInstance;
  const searchParams = Object.fromEntries(getRequestSearchParams(req));
  const isSamlSsoEnabled = await getIsSamlSsoEnabled();

  if (!isSamlSsoEnabled) {
    return responses.forbiddenResponse("SAML SSO is not enabled in your Formbricks license");
  }

  try {
    const { redirect_url } = await oauthController.authorize(searchParams as OAuthReq);

    if (!redirect_url) {
      return responses.internalServerErrorResponse("Failed to get redirect URL");
    }

    // 307, as before: `Response.redirect` alone would answer 302.
    return Response.redirect(redirect_url, 307);
  } catch (err: unknown) {
    const errorMessage = err instanceof Error ? err.message : "An unknown error occurred";

    return responses.internalServerErrorResponse(errorMessage);
  }
};

import "server-only";
import { APIError, type createAuthMiddleware, getAuthoritativeSessionFromCtx } from "better-auth/api";
import { prisma } from "@formbricks/database";

type AuthHookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

const VERIFY_TOTP_PATH = "/two-factor/verify-totp";

/** The error a raw HTTP confirmation of a pending 2FA setup gets. */
export const TWO_FACTOR_SETUP_CONFIRMATION_IN_APP_CODE = "TWO_FACTOR_SETUP_CONFIRMATION_IN_APP";

/**
 * Only `POST /api/internal/users/me/two-factor/enrollment/confirmation` may turn a pending 2FA setup on
 * (ENG-1825). Better Auth's `/two-factor/verify-totp` stays open over HTTP for the login form, and called
 * with a session on a user whose `TwoFactor` row is unverified it confirms the setup itself: 2FA comes on
 * with no licence check, no audit entry, no email and no other session signed out, and the backup codes
 * are never shown. So an HTTP request that does that is refused.
 *
 * The confirmation route calls `auth.api.verifyTOTP` in-process, which carries no `request`, so it passes.
 * The login form carries no session: Better Auth refuses an unverified row at sign-in itself. A session on
 * a verified row (the parked step-up checker) is left as it is.
 */
export const refuseHttpSetupConfirmationBeforeHandler = async (ctx: AuthHookContext): Promise<void> => {
  if (ctx.path !== VERIFY_TOTP_PATH || !ctx.request) return;

  const session = await getAuthoritativeSessionFromCtx(ctx);
  if (!session?.user?.id) return;

  const twoFactor = await prisma.twoFactor.findUnique({
    where: { userId: session.user.id },
    select: { verified: true },
  });
  if (twoFactor && !twoFactor.verified) {
    throw new APIError("FORBIDDEN", {
      message: "Confirm two-factor authentication in your account settings.",
      code: TWO_FACTOR_SETUP_CONFIRMATION_IN_APP_CODE,
    });
  }
};

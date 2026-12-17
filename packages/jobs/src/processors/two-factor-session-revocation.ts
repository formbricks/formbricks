import { createMissingOverrideHandler } from "@/src/processors/missing-override";
import type { TTwoFactorSessionRevocationJobData } from "@/src/types";

/**
 * Default handle for `two-factor-session-revocation.process`. The sign-out lives in `apps/web` and is
 * registered as a runtime override (ENG-1825); this fallback only runs when no override is wired, so it
 * logs and throws rather than reporting the sessions as signed out.
 */
export const processTwoFactorSessionRevocationJob =
  createMissingOverrideHandler<TTwoFactorSessionRevocationJobData>(
    "two-factor session revocation",
    (data) => ({
      userId: data.userId,
    })
  );

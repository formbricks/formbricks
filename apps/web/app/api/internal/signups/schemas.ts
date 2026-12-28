import { z } from "zod";
import { SETUP_TOKEN_MAX_LENGTH } from "@formbricks/types/instance";
import { ZUserLocale } from "@formbricks/types/user";
import { EMAILED_TOKEN_MAX } from "@/app/api/internal/lib/limits";
import { IS_TURNSTILE_CONFIGURED } from "@/lib/constants";
import { ZSignupInput } from "@/modules/auth/signup/lib/signup-input";

/** A Turnstile response token. Cloudflare's are at most 2048 characters; this leaves room. */
export const TURNSTILE_TOKEN_MAX = 4096;

/**
 * `POST /api/internal/signups`: the only way to create a credential account (ENG-3988).
 *
 * The Turnstile requirement is checked on the object, not on the field: Zod skips a field's refinements
 * when an optional value is absent, so a field-level `.refine` let a request with no `turnstileToken` at
 * all through validation. It was still stopped by the operation's own guard, but as an error-level
 * "Server configuration error" instead of a validation error.
 *
 * Extends the form's own fields (name, email and password), so the form and the endpoint cannot disagree.
 *
 * `setupToken` is for automated installs: it creates the first administrator in one request. The setup page
 * exchanges the token for a cookie first (`/api/internal/setup-token-verifications`), so the form never
 * sends it. Only read when the sign-up is the fresh-instance exception (ENG-7313).
 */
export const ZSignupBody = ZSignupInput.extend({
  setupToken: z.string().max(SETUP_TOKEN_MAX_LENGTH).optional(),
  inviteToken: z.string().max(EMAILED_TOKEN_MAX).optional(),
  userLocale: ZUserLocale.optional(),
  turnstileToken: z.string().max(TURNSTILE_TOKEN_MAX).optional(),
  subscribeToSecurityUpdates: z.boolean().optional(),
  subscribeToProductUpdates: z.boolean().optional(),
})
  .strict()
  .refine((input) => !IS_TURNSTILE_CONFIGURED || Boolean(input.turnstileToken), {
    message: "CAPTCHA verification required",
    path: ["turnstileToken"],
  });

export type TSignupBody = z.infer<typeof ZSignupBody>;

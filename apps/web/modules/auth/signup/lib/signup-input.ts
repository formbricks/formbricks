import { z } from "zod";
import { SETUP_TOKEN_MAX_LENGTH } from "@formbricks/types/instance";
import { ZUserEmail, ZUserName, ZUserPassword } from "@formbricks/types/user";

/** A user's display name at sign-up. `ZUserName` has no upper bound of its own. */
export const SIGNUP_NAME_MAX = 255;

/**
 * The fields a person types into the signup form. The form keeps its submit button disabled until they
 * pass, and the signup endpoint's body (`app/api/internal/signups/schemas.ts`) extends this same object,
 * so the form never lets through what the signup would refuse.
 */
export const ZSignupInput = z.object({
  name: ZUserName.max(SIGNUP_NAME_MAX),
  email: ZUserEmail,
  password: ZUserPassword,
  setupToken: z.string().max(SETUP_TOKEN_MAX_LENGTH).optional(),
});

export type TSignupInput = z.infer<typeof ZSignupInput>;

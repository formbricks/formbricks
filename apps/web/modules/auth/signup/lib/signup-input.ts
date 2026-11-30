import { z } from "zod";
import { SETUP_TOKEN_MAX_LENGTH } from "@formbricks/types/instance";
import { ZUserName, ZUserPassword } from "@formbricks/types/user";

/**
 * What the signup form accepts before it lets the person submit: the submit button stays disabled until
 * every field passes. The server checks the same fields again (`app/api/internal/signups/schemas.ts`).
 */
export const ZSignupInput = z.object({
  name: ZUserName,
  email: z.email(),
  password: ZUserPassword,
  setupToken: z.string().max(SETUP_TOKEN_MAX_LENGTH).optional(),
});

export type TSignupInput = z.infer<typeof ZSignupInput>;

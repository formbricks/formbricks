import { z } from "zod";
import { SETUP_TOKEN_MAX_LENGTH } from "@formbricks/types/instance";

export const ZSetupTokenVerificationBody = z
  .object({ token: z.string().min(1).max(SETUP_TOKEN_MAX_LENGTH) })
  .strict();

export type TSetupTokenVerificationBody = z.infer<typeof ZSetupTokenVerificationBody>;

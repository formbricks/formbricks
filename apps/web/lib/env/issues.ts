import { z } from "zod";
import { type TAIConfigurationEnv } from "./ai";
import { type TAuthConfigurationEnv, type TAuthzedConfigurationEnv } from "./authorization";
import { type TSesConfigurationEnv } from "./mail";

type TEnvironmentIssuePath =
  | keyof TAIConfigurationEnv
  | keyof TAuthzedConfigurationEnv
  | keyof TAuthConfigurationEnv
  | keyof TSesConfigurationEnv
  | "EMAIL_SEND_AUDIT_ENABLED"
  | "EMAIL_SEND_AUDIT_BUCKET"
  | "EMAIL_SEND_AUDIT_KMS_KEY_ARN"
  | "EMAIL_SEND_AUDIT_HMAC_KEY_ARN";

export const addEnvIssue = (ctx: z.RefinementCtx, path: TEnvironmentIssuePath, message: string): void => {
  ctx.addIssue({
    code: "custom",
    path: [path],
    message,
  });
};

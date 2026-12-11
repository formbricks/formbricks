import { z } from "zod";
import { addEnvIssue } from "./issues";

// SES-specific headers are opt-in; validate the pair before any email is sent.
export const ZSesConfigurationEnv = z.object({
  SES_CONFIGURATION_SET: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_-]+$/)
    .optional(),
  SES_EMAIL_ENVIRONMENT: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_-]+$/)
    .optional(),
});

export type TSesConfigurationEnv = z.infer<typeof ZSesConfigurationEnv>;

export const validateSesConfiguration = (values: TSesConfigurationEnv, ctx: z.RefinementCtx): void => {
  if (values.SES_CONFIGURATION_SET && !values.SES_EMAIL_ENVIRONMENT) {
    addEnvIssue(
      ctx,
      "SES_EMAIL_ENVIRONMENT",
      "SES_EMAIL_ENVIRONMENT is required when SES_CONFIGURATION_SET is set"
    );
  }
  if (values.SES_EMAIL_ENVIRONMENT && !values.SES_CONFIGURATION_SET) {
    addEnvIssue(
      ctx,
      "SES_CONFIGURATION_SET",
      "SES_CONFIGURATION_SET is required when SES_EMAIL_ENVIRONMENT is set"
    );
  }
};

export const ZEmailSendAuditEnv = z.object({
  EMAIL_SEND_AUDIT_ENABLED: z.enum(["1", "0"]).optional(),
  EMAIL_SEND_AUDIT_BUCKET: z.string().min(1).optional(),
  EMAIL_SEND_AUDIT_KMS_KEY_ARN: z.string().min(1).optional(),
  EMAIL_SEND_AUDIT_HMAC_KEY_ARN: z.string().min(1).optional(),
  SES_EMAIL_ENVIRONMENT: ZSesConfigurationEnv.shape.SES_EMAIL_ENVIRONMENT,
});

export const validateEmailSendAuditConfiguration = (
  values: z.infer<typeof ZEmailSendAuditEnv>,
  ctx: z.RefinementCtx
): void => {
  if (values.EMAIL_SEND_AUDIT_ENABLED !== "1") return;
  if (values.SES_EMAIL_ENVIRONMENT !== "production_eu" && values.SES_EMAIL_ENVIRONMENT !== "staging") {
    addEnvIssue(
      ctx,
      "EMAIL_SEND_AUDIT_ENABLED",
      "Email send auditing is limited to EU production and staging"
    );
  }
  for (const key of [
    "EMAIL_SEND_AUDIT_BUCKET",
    "EMAIL_SEND_AUDIT_KMS_KEY_ARN",
    "EMAIL_SEND_AUDIT_HMAC_KEY_ARN",
  ] as const) {
    if (!values[key]) addEnvIssue(ctx, key, `${key} is required when email send auditing is enabled`);
  }
};

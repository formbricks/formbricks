import { createEnv } from "@t3-oss/env-nextjs";
import { logger } from "@formbricks/logger";
import { throwEnvValidationError } from "./env-validation-error";
import { ZAIConfigurationEnv, validateActiveAIProviderConfiguration } from "./env/ai";
import {
  ZAuthConfigurationEnv,
  ZAuthzedConfigurationEnv,
  validateAuthConfiguration,
  validateAuthzedConfiguration,
} from "./env/authorization";
import { addEnvIssue } from "./env/issues";
import {
  ZEmailSendAuditEnv,
  ZSesConfigurationEnv,
  validateEmailSendAuditConfiguration,
  validateSesConfiguration,
} from "./env/mail";
import { readRuntimeEnv } from "./env/runtime-values";
import { SERVER_ENV_SCHEMA } from "./env/server-schema";

const parsedEnv = createEnv({
  onValidationError: throwEnvValidationError,
  /*
   * Serverside Environment variables, not available on the client.
   * Will throw if you access these variables on the client.
   */
  server: SERVER_ENV_SCHEMA,
  client: {},

  /*
   * Due to how Next.js bundles environment variables on Edge and Client,
   * we need to manually destructure them to make sure all are included in bundle.
   *
   * 💡 You'll get type errors if not all variables from `server` & `client` are included here.
   */
  runtimeEnv: readRuntimeEnv(),
});

const ZPostParseEnv = ZAIConfigurationEnv.extend(ZAuthzedConfigurationEnv.shape)
  .extend(ZSesConfigurationEnv.shape)
  .extend(ZEmailSendAuditEnv.shape)
  .superRefine(validateActiveAIProviderConfiguration)
  .superRefine(validateAuthzedConfiguration)
  .superRefine(validateSesConfiguration)
  .superRefine(validateEmailSendAuditConfiguration);

const postParseResult = ZPostParseEnv.safeParse(parsedEnv);

if (!postParseResult.success) {
  throwEnvValidationError(postParseResult.error.issues);
}

export const env = parsedEnv;

/**
 * v6 has no legacy authorization fallback. Validate configuration before serving
 * requests, not during builds or diagnostic CLI imports. This never contacts SpiceDB.
 */
export const assertAuthzedRuntimeConfiguration = (): void => {
  const result = ZAuthzedConfigurationEnv.superRefine((values, ctx) => {
    if (values.AUTHZED_ENABLED !== "true" && values.AUTHZED_ENABLED !== "1") {
      addEnvIssue(
        ctx,
        "AUTHZED_ENABLED",
        "Formbricks v6 requires AUTHZED_ENABLED=true; configure SpiceDB before starting the server. See https://formbricks.com/docs/self-hosting/configuration/authzed-operations"
      );
    }
    // Report missing credentials even when enablement was omitted.
    validateAuthzedConfiguration({ ...values, AUTHZED_ENABLED: "true" }, ctx);
    if (values.AUTHZED_CONSISTENCY !== "fully_consistent") {
      // Name the value found: a pre-v6 .env carries `minimize_latency`, and the fix is a one-line edit.
      // Safe to echo — the schema has already narrowed it to an enum member or undefined.
      const current =
        values.AUTHZED_CONSISTENCY === undefined ? "is not set" : `is "${values.AUTHZED_CONSISTENCY}"`;
      addEnvIssue(
        ctx,
        "AUTHZED_CONSISTENCY",
        `Formbricks v6 requires AUTHZED_CONSISTENCY=fully_consistent, but it ${current}. Set AUTHZED_CONSISTENCY=fully_consistent in your .env or deployment environment and restart. See https://formbricks.com/docs/self-hosting/configuration/authzed-operations`
      );
    }
  }).safeParse(env);

  if (!result.success) {
    throwEnvValidationError(result.error.issues);
  }
};

/**
 * Refuse to start without an auth secret.
 *
 * Deliberately a runtime assertion rather than a module-eval refinement — see
 * `ZAuthConfigurationEnv`. Called from `instrumentation.ts` (behind the build-phase guard) and from
 * `scripts/docker/validate-env.ts --server`, which the container entrypoint runs before migrations.
 * Without it, a fresh install that set neither variable signs in and only then discovers that invites
 * and verification links cannot be minted.
 */
export const assertAuthRuntimeConfiguration = (): void => {
  const result = ZAuthConfigurationEnv.superRefine(validateAuthConfiguration).safeParse(env);

  if (!result.success) {
    throwEnvValidationError(result.error.issues);
  }
};

/**
 * Warn about the two auth-secret configurations that work but will bite.
 *
 * Never logs the secrets, their lengths, or any prefix of them: this goes to pino and on to SigNoz,
 * and the precedent for anything secret-adjacent is `auth.ts`'s `sendVerificationEmail`, which logs
 * the domain and never the address, the token, or the URL.
 */
export const warnOnAuthSecretRisks = (): void => {
  // Compared verbatim: two secrets differing only in trailing whitespace ARE different secrets, and
  // that is exactly the pair an operator most needs told about.
  const betterAuthSecret = env.BETTER_AUTH_SECRET;
  const nextAuthSecret = env.NEXTAUTH_SECRET;

  // The add-instead-of-rename footgun: BETTER_AUTH_SECRET wins, so adding it with a NEW value rather
  // than moving the existing one across silently invalidates every session and every outstanding
  // invite, verification and email-change link.
  if (betterAuthSecret && nextAuthSecret && betterAuthSecret !== nextAuthSecret) {
    logger.warn(
      "BETTER_AUTH_SECRET and NEXTAUTH_SECRET are both set to different values. BETTER_AUTH_SECRET wins, " +
        "so sessions and outstanding invite, verification and email-change links signed with the other one " +
        "are no longer valid. To keep them, set BETTER_AUTH_SECRET to the value NEXTAUTH_SECRET already had."
    );
  }

  // Better Auth warns below 32 too; ours is the actionable version, since we accept the shorter value.
  const resolvedSecret = betterAuthSecret ?? nextAuthSecret;
  if (resolvedSecret && resolvedSecret.length < 32) {
    logger.warn(
      "The configured auth secret is shorter than the recommended 32 characters. It signs session " +
        "cookies and every invite, verification and email-change token, so a short one is worth rotating " +
        "— generate a replacement with `openssl rand -hex 32`. Rotating invalidates existing sessions and links."
    );
  }
};

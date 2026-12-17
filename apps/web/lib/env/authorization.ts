import { z } from "zod";
import { addEnvIssue } from "./issues";
import { hasValue } from "./shared";

export const ZAuthzedBoolean = z.enum(["true", "false", "1", "0"]);

export const ZAuthzedConsistency = z.enum(["minimize_latency", "fully_consistent"]).optional();

export const ZAuthzedToken = z
  .string()
  .refine((value) => value.trim().length > 0, {
    message: "AUTHZED_TOKEN must not be empty",
  })
  .optional();

const isValidAuthzedEndpoint = (value: string): boolean => {
  if (/\s/.test(value) || value.includes("/") || /[@?#]/.test(value)) {
    return false;
  }

  const portMatch = value.startsWith("[") ? /^\[[^\]]+\]:(\d+)$/.exec(value) : /^[^:]+:(\d+)$/.exec(value);

  if (!portMatch) {
    return false;
  }

  const port = Number(portMatch[1]);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return false;
  }

  try {
    const endpoint = new URL(`http://${value}`);

    return (
      endpoint.hostname.length > 0 &&
      endpoint.username === "" &&
      endpoint.password === "" &&
      endpoint.pathname === "/" &&
      endpoint.search === "" &&
      endpoint.hash === ""
    );
  } catch {
    return false;
  }
};

export const ZAuthzedEndpoint = z
  .string()
  .refine(isValidAuthzedEndpoint, {
    message: "AUTHZED_ENDPOINT must be a valid host:port without a URL scheme or path",
  })
  .optional();

export const ZAuthzedSystemKey = z
  .string()
  .regex(/^(?=.{3,64}$)[a-z_](?:[a-z0-9_]*[a-z0-9])$/, {
    message: "AUTHZED_SYSTEM_KEY must be a valid 3-64 character SpiceDB identifier",
  })
  .optional();

export const ZAuthzedConfigurationEnv = z.object({
  AUTHZED_CONSISTENCY: ZAuthzedConsistency,
  AUTHZED_ENABLED: ZAuthzedBoolean.optional(),
  AUTHZED_ENDPOINT: ZAuthzedEndpoint,
  AUTHZED_INSECURE: ZAuthzedBoolean.optional(),
  AUTHZED_SYSTEM_KEY: ZAuthzedSystemKey,
  AUTHZED_TOKEN: ZAuthzedToken,
});

export type TAuthzedConfigurationEnv = z.infer<typeof ZAuthzedConfigurationEnv>;

export const validateAuthzedConfiguration = (
  values: TAuthzedConfigurationEnv,
  ctx: z.RefinementCtx
): void => {
  const isEnabled = values.AUTHZED_ENABLED === "true" || values.AUTHZED_ENABLED === "1";

  if (!isEnabled) {
    return;
  }

  if (!values.AUTHZED_ENDPOINT) {
    addEnvIssue(ctx, "AUTHZED_ENDPOINT", "AUTHZED_ENDPOINT is required when AuthZed is enabled");
  }

  if (!values.AUTHZED_TOKEN) {
    addEnvIssue(ctx, "AUTHZED_TOKEN", "AUTHZED_TOKEN is required when AuthZed is enabled");
  }

  if (!values.AUTHZED_SYSTEM_KEY) {
    addEnvIssue(ctx, "AUTHZED_SYSTEM_KEY", "AUTHZED_SYSTEM_KEY is required when AuthZed is enabled");
  }
};

/**
 * The auth secret pair, validated at server start rather than at import.
 *
 * Kept out of the module-eval `superRefine` chain on purpose, for the same reason
 * `assertAuthzedRuntimeConfiguration` is: `next build`, the AuthZed CLI and the typegen script all
 * import this module with no secrets in scope, and a hard requirement there would fail the build
 * rather than the misconfigured boot.
 */
export const ZAuthConfigurationEnv = z.object({
  BETTER_AUTH_SECRET: z.string().optional(),
  NEXTAUTH_SECRET: z.string().optional(),
});

export type TAuthConfigurationEnv = z.infer<typeof ZAuthConfigurationEnv>;

/** The floor Better Auth itself only warns about, and the one this file used to enforce via `.min(32)`. */
const MIN_AUTH_SECRET_LENGTH = 32;

export const validateAuthConfiguration = (values: TAuthConfigurationEnv, ctx: z.RefinementCtx): void => {
  const betterAuthSecret = values.BETTER_AUTH_SECRET;
  const legacySecret = values.NEXTAUTH_SECRET;

  if (!hasValue(betterAuthSecret) && !hasValue(legacySecret)) {
    addEnvIssue(
      ctx,
      "BETTER_AUTH_SECRET",
      "BETTER_AUTH_SECRET is required. Generate one with `openssl rand -hex 32`. " +
        "(An instance that predates the rename may set NEXTAUTH_SECRET instead; either is accepted. " +
        "AUTH_SECRET is not: Better Auth reads it, but Formbricks signs its own tokens and does not.)"
    );
    return;
  }

  // The length floor, kept where it still buys something and dropped only where it would trap someone.
  //
  // It applies when BETTER_AUTH_SECRET is the ONLY secret set — a fresh install, which has no migration
  // constraint and would otherwise lose a guard it used to have: Better Auth's own sub-32 check is a
  // `logger.warn` that scrolls past, and those characters become the HMAC key for session cookies and
  // for every invite, verification, email-change and survey-PIN token.
  //
  // It does NOT apply when NEXTAUTH_SECRET is also set. That is the rename-in-progress shape this
  // ticket exists to support: an operator copying a shorter legacy secret onto the new name must not be
  // forced to change its value, because changing it signs everyone out and voids outstanding links.
  // A legacy-only instance is likewise left alone — it boots today with no floor at all.
  if (
    hasValue(betterAuthSecret) &&
    !hasValue(legacySecret) &&
    betterAuthSecret.length < MIN_AUTH_SECRET_LENGTH
  ) {
    addEnvIssue(
      ctx,
      "BETTER_AUTH_SECRET",
      `BETTER_AUTH_SECRET must be at least ${MIN_AUTH_SECRET_LENGTH} characters. ` +
        "Generate one with `openssl rand -hex 32`. (Renaming a shorter secret from an older instance? " +
        "Keep NEXTAUTH_SECRET set alongside it and the existing value is accepted as-is.)"
    );
  }
};

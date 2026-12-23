import { z } from "zod";
import { AI_PROVIDERS } from "@formbricks/types/ai";
import { AI_MAX_TIMEOUT_MULTIPLIER } from "@formbricks/types/ai-timeout";
import { addEnvIssue } from "./issues";
import { emptyStringToUndefined, isHttpUrl } from "./shared";

const ZActiveAIProvider = z.enum(AI_PROVIDERS);

const isLoopbackHost = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname === "127.0.0.1" ||
  hostname === "[::1]" ||
  hostname === "::1";

// Mirrors isSecureCredentialUrl in packages/ai: the client secret is sent to this URL, so plain http is
// only acceptable on loopback. Not imported from @formbricks/ai on purpose — next.config.mjs and the
// pre-build scripts load this module, and that package drags the whole AI SDK graph in with it. The
// two copies are held together by `env.openai-oauth-cube-and-scheduling.test.ts` ("agrees with @formbricks/ai"),
// which checks startup validation against the package's predicate over the same table of URLs.
const isSecureCredentialUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname));
  } catch {
    return false;
  }
};

const ZOpenAICompatibleBaseUrl = z.url().refine(isHttpUrl, {
  message: "AI_OPENAI_COMPATIBLE_BASE_URL must be a valid http(s) URL",
});

export const ZAIConfigurationEnv = z.object({
  AI_PROVIDER: ZActiveAIProvider.optional(),
  AI_MODEL: z.string().optional(),
  AI_GOOGLE_CLOUD_PROJECT: z.string().optional(),
  AI_GOOGLE_CLOUD_LOCATION: z.string().optional(),
  AI_GOOGLE_CLOUD_CREDENTIALS_JSON: z.string().optional(),
  AI_GOOGLE_CLOUD_APPLICATION_CREDENTIALS: z.string().optional(),
  AI_AWS_REGION: z.string().optional(),
  AI_AWS_ACCESS_KEY_ID: z.string().optional(),
  AI_AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AI_AZURE_API_KEY: z.string().optional(),
  AI_AZURE_BASE_URL: z.url().optional(),
  AI_AZURE_RESOURCE_NAME: z.string().optional(),
  AI_OPENAI_COMPATIBLE_BASE_URL: ZOpenAICompatibleBaseUrl.optional(),
  AI_OPENAI_COMPATIBLE_API_KEY: z.string().optional(),
  AI_OPENAI_COMPATIBLE_PROVIDER_NAME: z.string().optional(),
  AI_OPENAI_COMPATIBLE_SUPPORTS_STRUCTURED_OUTPUTS: z.string().optional(),
  AI_OPENAI_COMPATIBLE_HEADERS_JSON: z.string().optional(),
  AI_OPENAI_COMPATIBLE_QUERY_PARAMS_JSON: z.string().optional(),
  AI_OPENAI_COMPATIBLE_AUTH_MODE: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_ID: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_SECRET: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_SCOPE: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_EXTRA_PARAMS_JSON: z.string().optional(),
});

export type TAIConfigurationEnv = z.infer<typeof ZAIConfigurationEnv>;

const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const validateActiveAIModel = (values: TAIConfigurationEnv, ctx: z.RefinementCtx): void => {
  if (values.AI_PROVIDER && !values.AI_MODEL) {
    addEnvIssue(ctx, "AI_MODEL", "AI_MODEL is required when AI_PROVIDER is set");
  }
};

const validateAwsAIConfiguration = (values: TAIConfigurationEnv, ctx: z.RefinementCtx): void => {
  if (!values.AI_AWS_REGION) {
    addEnvIssue(ctx, "AI_AWS_REGION", "AI_AWS_REGION is required when AI_PROVIDER=aws");
  }

  if (!values.AI_AWS_ACCESS_KEY_ID) {
    addEnvIssue(ctx, "AI_AWS_ACCESS_KEY_ID", "AI_AWS_ACCESS_KEY_ID is required when AI_PROVIDER=aws");
  }

  if (!values.AI_AWS_SECRET_ACCESS_KEY) {
    addEnvIssue(ctx, "AI_AWS_SECRET_ACCESS_KEY", "AI_AWS_SECRET_ACCESS_KEY is required when AI_PROVIDER=aws");
  }
};

const validateGoogleAIConfiguration = (values: TAIConfigurationEnv, ctx: z.RefinementCtx): void => {
  if (!values.AI_GOOGLE_CLOUD_PROJECT) {
    addEnvIssue(
      ctx,
      "AI_GOOGLE_CLOUD_PROJECT",
      "AI_GOOGLE_CLOUD_PROJECT is required when AI_PROVIDER=google"
    );
  }

  if (!values.AI_GOOGLE_CLOUD_LOCATION) {
    addEnvIssue(
      ctx,
      "AI_GOOGLE_CLOUD_LOCATION",
      "AI_GOOGLE_CLOUD_LOCATION is required when AI_PROVIDER=google"
    );
  }

  if (values.AI_GOOGLE_CLOUD_CREDENTIALS_JSON) {
    try {
      const parsedCredentials = JSON.parse(values.AI_GOOGLE_CLOUD_CREDENTIALS_JSON) as unknown;

      if (!isJsonObject(parsedCredentials)) {
        throw new Error("AI_GOOGLE_CLOUD_CREDENTIALS_JSON must be a JSON object");
      }
    } catch {
      addEnvIssue(
        ctx,
        "AI_GOOGLE_CLOUD_CREDENTIALS_JSON",
        "AI_GOOGLE_CLOUD_CREDENTIALS_JSON must be a valid JSON object"
      );
    }
  }
};

const validateAzureAIConfiguration = (values: TAIConfigurationEnv, ctx: z.RefinementCtx): void => {
  if (!values.AI_AZURE_API_KEY) {
    addEnvIssue(ctx, "AI_AZURE_API_KEY", "AI_AZURE_API_KEY is required when AI_PROVIDER=azure");
  }

  if (!values.AI_AZURE_BASE_URL && !values.AI_AZURE_RESOURCE_NAME) {
    addEnvIssue(
      ctx,
      "AI_AZURE_BASE_URL",
      "AI_AZURE_BASE_URL or AI_AZURE_RESOURCE_NAME is required when AI_PROVIDER=azure"
    );
  }
};

const isStringRecord = (value: unknown): value is Record<string, string> =>
  isJsonObject(value) && Object.values(value).every((entry) => typeof entry === "string");

// Mirrors parseStringRecordJson in packages/ai so headers/query params that the provider rejects
// fail at startup instead of only when an AI flow runs.
const validateStringRecordEnv = (
  ctx: z.RefinementCtx,
  path: keyof TAIConfigurationEnv,
  value: string | undefined
): void => {
  if (!value) {
    return;
  }

  try {
    const parsedValue = JSON.parse(value) as unknown;

    if (!isStringRecord(parsedValue)) {
      throw new Error(`${path} must be a JSON object of string values`);
    }
  } catch {
    addEnvIssue(ctx, path, `${path} must be a JSON object of string values`);
  }
};

const OPENAI_COMPATIBLE_AUTH_MODES = ["api-key", "oauth2-client-credentials"] as const;

const OPENAI_COMPATIBLE_OAUTH_AUTH_STYLES = ["basic", "post"] as const;

const OAUTH_MODE_REQUIREMENT = "when AI_OPENAI_COMPATIBLE_AUTH_MODE=oauth2-client-credentials";

const isOneOf = (allowed: readonly string[], value: string | undefined): boolean =>
  !value?.trim() || allowed.includes(value.trim());

// Mirrors the openai-compatible adapter's validate in packages/ai. Messages name the variable and
// never echo its value: the client secret sits next to these in the same environment.
const validateOpenAICompatibleAuthConfiguration = (
  values: TAIConfigurationEnv,
  ctx: z.RefinementCtx
): void => {
  const authMode = values.AI_OPENAI_COMPATIBLE_AUTH_MODE?.trim();

  if (!isOneOf(OPENAI_COMPATIBLE_AUTH_MODES, authMode)) {
    addEnvIssue(
      ctx,
      "AI_OPENAI_COMPATIBLE_AUTH_MODE",
      `AI_OPENAI_COMPATIBLE_AUTH_MODE must be one of: ${OPENAI_COMPATIBLE_AUTH_MODES.join(", ")}`
    );
    return;
  }

  // Stray OAUTH_* variables in api-key mode are ignored, exactly as the adapter ignores them.
  if (authMode !== "oauth2-client-credentials") {
    return;
  }

  // In this mode every model request carries a bearer token, so the base URL is held to the same
  // rule as the token URL. (In api-key mode plain http stays allowed for a keyless internal endpoint.)
  const baseUrl = values.AI_OPENAI_COMPATIBLE_BASE_URL?.trim();

  if (baseUrl && !isSecureCredentialUrl(baseUrl)) {
    addEnvIssue(
      ctx,
      "AI_OPENAI_COMPATIBLE_BASE_URL",
      `AI_OPENAI_COMPATIBLE_BASE_URL must be an https URL ${OAUTH_MODE_REQUIREMENT} (plain http is only allowed on localhost)`
    );
  }

  const tokenUrl = values.AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL?.trim();

  if (!tokenUrl) {
    addEnvIssue(
      ctx,
      "AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL",
      `AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL is required ${OAUTH_MODE_REQUIREMENT}`
    );
  } else if (!isSecureCredentialUrl(tokenUrl)) {
    addEnvIssue(
      ctx,
      "AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL",
      "AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL must be an https URL (plain http is only allowed on localhost)"
    );
  }

  for (const path of [
    "AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_ID",
    "AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_SECRET",
  ] as const) {
    if (!values[path]?.trim()) {
      addEnvIssue(ctx, path, `${path} is required ${OAUTH_MODE_REQUIREMENT}`);
    }
  }

  if (!isOneOf(OPENAI_COMPATIBLE_OAUTH_AUTH_STYLES, values.AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE)) {
    addEnvIssue(
      ctx,
      "AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE",
      `AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE must be one of: ${OPENAI_COMPATIBLE_OAUTH_AUTH_STYLES.join(", ")}`
    );
  }

  validateStringRecordEnv(
    ctx,
    "AI_OPENAI_COMPATIBLE_OAUTH_EXTRA_PARAMS_JSON",
    values.AI_OPENAI_COMPATIBLE_OAUTH_EXTRA_PARAMS_JSON
  );

  if (values.AI_OPENAI_COMPATIBLE_API_KEY?.trim()) {
    addEnvIssue(
      ctx,
      "AI_OPENAI_COMPATIBLE_API_KEY",
      "AI_OPENAI_COMPATIBLE_API_KEY must not be set when AI_OPENAI_COMPATIBLE_AUTH_MODE=oauth2-client-credentials"
    );
  }
};

const validateOpenAICompatibleAIConfiguration = (values: TAIConfigurationEnv, ctx: z.RefinementCtx): void => {
  if (!values.AI_OPENAI_COMPATIBLE_BASE_URL) {
    addEnvIssue(
      ctx,
      "AI_OPENAI_COMPATIBLE_BASE_URL",
      "AI_OPENAI_COMPATIBLE_BASE_URL is required when AI_PROVIDER=openai-compatible"
    );
  }

  validateStringRecordEnv(ctx, "AI_OPENAI_COMPATIBLE_HEADERS_JSON", values.AI_OPENAI_COMPATIBLE_HEADERS_JSON);
  validateStringRecordEnv(
    ctx,
    "AI_OPENAI_COMPATIBLE_QUERY_PARAMS_JSON",
    values.AI_OPENAI_COMPATIBLE_QUERY_PARAMS_JSON
  );
  validateOpenAICompatibleAuthConfiguration(values, ctx);
};

export const validateActiveAIProviderConfiguration = (
  values: TAIConfigurationEnv,
  ctx: z.RefinementCtx
): void => {
  validateActiveAIModel(values, ctx);

  if (!values.AI_PROVIDER) {
    return;
  }

  const providerValidators: Record<
    z.infer<typeof ZActiveAIProvider>,
    (values: TAIConfigurationEnv, ctx: z.RefinementCtx) => void
  > = {
    aws: validateAwsAIConfiguration,
    google: validateGoogleAIConfiguration,
    azure: validateAzureAIConfiguration,
    "openai-compatible": validateOpenAICompatibleAIConfiguration,
  };

  providerValidators[values.AI_PROVIDER](values, ctx);
};

export const AI_SELECTION_ENV_SCHEMA = {
  AI_TIMEOUT_MULTIPLIER: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().min(1).max(AI_MAX_TIMEOUT_MULTIPLIER).default(1)
  ),
  AI_PROVIDER: ZActiveAIProvider.optional(),
  AI_MODEL: z.string().optional(),
};

export const GOOGLE_AI_ENV_SCHEMA = {
  AI_GOOGLE_CLOUD_PROJECT: z.string().optional(),
  AI_GOOGLE_CLOUD_LOCATION: z.string().optional(),
  AI_GOOGLE_CLOUD_CREDENTIALS_JSON: z.string().optional(),
  AI_GOOGLE_CLOUD_APPLICATION_CREDENTIALS: z.string().optional(),
};

export const AWS_AZURE_OPENAI_ENV_SCHEMA = {
  AI_AWS_REGION: z.string().optional(),
  AI_AWS_ACCESS_KEY_ID: z.string().optional(),
  AI_AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AI_AWS_SESSION_TOKEN: z.string().optional(),
  AI_AZURE_BASE_URL: z.url().optional(),
  AI_AZURE_API_KEY: z.string().optional(),
  AI_AZURE_API_VERSION: z.string().optional(),
  AI_AZURE_RESOURCE_NAME: z.string().optional(),
  AI_OPENAI_COMPATIBLE_BASE_URL: ZOpenAICompatibleBaseUrl.optional(),
  AI_OPENAI_COMPATIBLE_API_KEY: z.string().optional(),
  AI_OPENAI_COMPATIBLE_PROVIDER_NAME: z.string().optional(),
  AI_OPENAI_COMPATIBLE_SUPPORTS_STRUCTURED_OUTPUTS: z.string().optional(),
  AI_OPENAI_COMPATIBLE_HEADERS_JSON: z.string().optional(),
  AI_OPENAI_COMPATIBLE_QUERY_PARAMS_JSON: z.string().optional(),
  AI_OPENAI_COMPATIBLE_AUTH_MODE: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_ID: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_SECRET: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_SCOPE: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE: z.string().optional(),
  AI_OPENAI_COMPATIBLE_OAUTH_EXTRA_PARAMS_JSON: z.string().optional(),
};

import { z } from "zod";
import { SETUP_TOKEN_MAX_LENGTH, SETUP_TOKEN_MIN_LENGTH } from "@formbricks/types/instance";
import { AI_SELECTION_ENV_SCHEMA, AWS_AZURE_OPENAI_ENV_SCHEMA, GOOGLE_AI_ENV_SCHEMA } from "./ai";
import {
  ZAuthzedBoolean,
  ZAuthzedConsistency,
  ZAuthzedEndpoint,
  ZAuthzedSystemKey,
  ZAuthzedToken,
} from "./authorization";
import { ZSesConfigurationEnv } from "./mail";
import { ZCimdClientIdList, ZDcrRedirectUriList, ZMcpOauthJwksUrl } from "./mcp";
import {
  SDK_SURVEY_LIMIT_ERROR,
  ZOptionalNonEmptyString,
  ZOptionalVerbatimSecret,
  ZSurveySchedulingLocalHour,
  ZSurveySchedulingLocalMinute,
  ZSurveySchedulingTimeZone,
  emptyStringToUndefined,
} from "./shared";

const ZSignupDomain = z
  .hostname()
  .transform((domain) => domain.replace(/\.$/, ""))
  .pipe(z.string().includes("."));

export const SERVER_ENV_SCHEMA = {
  ...AI_SELECTION_ENV_SCHEMA,
  AIRTABLE_CLIENT_ID: z.string().optional(),
  // Build-time asset host (next.config.mjs `assetPrefix`, inlined through its `env`); the page CSP allows it.
  ASSET_PREFIX_URL: z.string().optional(),
  // The AWS SDK's own region variable, which the storage client falls back to without S3_REGION. Read
  // only so the page CSP allows the bucket the browser uploads to.
  AWS_REGION: z.string().optional(),
  AZUREAD_CLIENT_ID: z.string().optional(),
  AZUREAD_CLIENT_SECRET: z.string().optional(),
  AZUREAD_TENANT_ID: z.string().optional(),
  CRON_SECRET: z.string().optional(),
  BREVO_API_KEY: z.string().optional(),
  BREVO_LIST_ID: z.string().optional(),
  DATABASE_URL: z.url(),
  DANGEROUSLY_ALLOW_WEBHOOK_INTERNAL_URLS: z.enum(["1", "0"]).optional(),
  // Bounded so a misconfiguration cannot pin a background-worker slot for minutes.
  WEBHOOK_DELIVERY_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(30_000).optional(),
  DEBUG_SHOW_RESET_LINK: z.enum(["1", "0"]).optional(),
  // DEBUG is a common ambient env var in CI/tooling, so we accept arbitrary strings here
  // and only treat "1" as enabling Formbricks-specific debug behavior downstream.
  DEBUG: z.string().optional(),
  // cuid2 rather than a bare string so a typo'd or foreign id (a uuid, an uppercase value) fails
  // at boot instead of silently provisioning SSO users into no organization at all. Permissive
  // enough for the cuid v1 ids that `Organization.id @default(cuid())` has always produced.
  AUTH_DEFAULT_ORGANIZATION_ID: z.cuid2().optional(),
  AUTH_DEFAULT_ORGANIZATION_ROLE: z.enum(["owner", "manager", "member", "billing"]).optional(),
  AUTH_DEFAULT_TEAM_ID: z.string().optional(),
  AUTH_SKIP_INVITE_FOR_SSO: z.enum(["1", "0"]).optional(),
  AUTHZED_CONSISTENCY: ZAuthzedConsistency,
  AUTHZED_ENABLED: ZAuthzedBoolean.optional(),
  AUTHZED_ENDPOINT: ZAuthzedEndpoint,
  AUTHZED_INSECURE: ZAuthzedBoolean.optional(),
  AUTHZED_SYSTEM_KEY: ZAuthzedSystemKey,
  AUTHZED_TOKEN: ZAuthzedToken,
  SIGNUP_BLOCKED_DOMAINS: ZOptionalNonEmptyString.transform((value) =>
    value ? value.split(",").map((domain) => domain.trim().toLowerCase()) : []
  ).pipe(z.array(ZSignupDomain)),
  // Cloud-only: when "1", the personal-email sign-up block also applies to invited users.
  // Default (unset/"0") exempts invites — see isSignupEmailDomainBlocked.
  SIGNUP_DOMAIN_CHECK_ON_INVITES: z.enum(["1", "0"]).optional(),
  /**
   * Grace window for single-use links minted before the ENG-2758 fix, which carry no `suToken`.
   *
   * An ISO 8601 date (`YYYY-MM-DD`); unsigned **encrypted** links are accepted until 00:00 UTC on
   * it, and rejected from then on. Unset means no grace at all, which is the secure default.
   *
   * While it is set the deployment accepts a single-use credential that is bound to no survey, so
   * a link issued for one survey opens any other on the same instance. On a multi-tenant
   * deployment that is cross-organisation. Set it only on a single-tenant instance, only long
   * enough to re-issue the outstanding links, and never without an explicit security decision.
   */
  SINGLE_USE_LEGACY_UNSIGNED_UNTIL: z.iso.date().optional(),
  BULLMQ_WORKER_CONCURRENCY: z.coerce.number().int().min(1).optional(),
  BULLMQ_WORKER_COUNT: z.coerce.number().int().min(1).optional(),
  BULLMQ_EXTERNAL_WORKER_ENABLED: z.enum(["1", "0"]).optional(),
  BULLMQ_WORKER_ENABLED: z.enum(["1", "0"]).optional(),
  E2E_TESTING: z.enum(["1", "0"]).optional(),
  EMAIL_AUTH_DISABLED: z.enum(["1", "0"]).optional(),
  // Scales the per-organization, per-sender and per-deployment email caps
  // (modules/email/lib/email-rate-limits.ts), for deployments that legitimately send more than the defaults
  // allow. Per-recipient caps are not scaled. Blank counts as unset, so a templated empty value does not stop
  // boot.
  EMAIL_RATE_LIMIT_MULTIPLIER: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().positive().max(100).optional().default(1)
  ),
  EMAIL_VERIFICATION_DISABLED: z.enum(["1", "0"]).optional(),
  ENCRYPTION_KEY: z.string(),
  ENTERPRISE_LICENSE_KEY: z.string().optional(),
  // Development only: a local licence server for QA. Ignored unless NODE_ENV is "development" and the
  // host is loopback (`resolveLicenseServerUrl` in modules/ee/license-check/lib/license-server-url.ts).
  ENTERPRISE_LICENSE_SERVER_URL: z.url().optional(),
  ENVIRONMENT: z.enum(["production", "staging"]).prefault("production"),
  GITHUB_ID: z.string().optional(),
  GITHUB_SECRET: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  ...GOOGLE_AI_ENV_SCHEMA,
  GOOGLE_SHEETS_CLIENT_ID: z.string().optional(),
  GOOGLE_SHEETS_CLIENT_SECRET: z.string().optional(),
  GOOGLE_SHEETS_REDIRECT_URL: z.string().optional(),
  ...AWS_AZURE_OPENAI_ENV_SCHEMA,
  CUBEJS_API_SECRET: z.string().trim().min(1),
  CUBEJS_API_URL: z.url(),
  CUBEJS_JWT_AUDIENCE: ZOptionalNonEmptyString,
  CUBEJS_JWT_ISSUER: ZOptionalNonEmptyString,
  HTTP_PROXY: z.url().optional(),
  HTTPS_PROXY: z.url().optional(),
  HUB_API_URL: z.url(),
  HUB_API_KEY: z.string().trim().min(1),
  TAXONOMY_ORGANIZATION_POLICY_TOKEN: ZOptionalNonEmptyString,
  IMPRINT_URL: z
    .url()
    .optional()
    .or(z.string().refine((str) => str === "")),
  IMPRINT_ADDRESS: z.string().optional(),
  INVITE_DISABLED: z.enum(["1", "0"]).optional(),
  INVITE_RATE_LIMIT_PER_24_HOURS: z.coerce.number().int().min(1).optional().default(50),
  // Workflows Webhook trigger (ENG-7177). The plain-HTTP switch is hard-ignored on Formbricks Cloud
  // (see `ALLOW_WORKFLOW_PLAIN_HTTP` in constants.ts).
  DANGEROUSLY_ALLOW_WORKFLOW_PLAIN_HTTP: z.enum(["1", "0"]).optional(),
  // Workflow HTTP request steps reaching private and internal addresses, separate from the Webhooks
  // integration's switch because Send test request shows the response body. Hard-ignored on Cloud
  // (see `WORKFLOW_ALLOW_INTERNAL_URLS` in constants.ts).
  DANGEROUSLY_ALLOW_WORKFLOW_INTERNAL_URLS: z.enum(["1", "0"]).optional(),
  WORKFLOW_WEBHOOK_DAILY_RUN_LIMIT: z.coerce.number().int().min(1).optional().default(10_000),
  WORKFLOW_WEBHOOK_ORG_CALLS_PER_MINUTE: z.coerce.number().int().min(1).optional().default(300),
  // Workflow run data retention (ENG-7186, ADR 0044): days after a run finished that its content is
  // cleared, and that an unchanged sample is kept.
  WORKFLOW_RUN_DATA_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).optional().default(90),
  // The workflow run queue (ADR 0087, 0088): jobs one web process works on at once on `workflow-runs`,
  // what one organization may have in progress, the run time limit and the wait per HTTP try. Each has
  // a default and an accepted range, so a self-hosted installation sizes them to its servers.
  WORKFLOW_RUN_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).optional().default(5),
  WORKFLOW_RUN_ORG_CONCURRENCY: z.coerce.number().int().min(1).max(1000).optional().default(5),
  WORKFLOW_RUN_TIME_LIMIT_MS: z.coerce.number().int().min(10_000).max(3_600_000).optional().default(300_000),
  WORKFLOW_HTTP_REQUEST_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(120_000)
    .optional()
    .default(30_000),
  PLAIN_APP_ID: z.string().optional(),
  PLAIN_CHAT_HMAC_SECRET: z.string().optional(),
  PLAIN_ACTIVE_CUSTOMER_LABEL_TYPE_ID: z.string().optional(),
  // Formbricks-in-Formbricks: dogfood in-app surveys. Points at the Formbricks
  // instance that hosts the surveys (defaults to Formbricks Cloud). When
  // FORMBRICKS_WORKSPACE_ID is set, the survey widget is mounted in the app.
  FORMBRICKS_WORKSPACE_ID: z.string().optional(),
  FORMBRICKS_APP_URL: z.url().optional(),
  IS_FORMBRICKS_CLOUD: z.enum(["1", "0"]).optional(),
  POSTHOG_KEY: z.string().optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error", "fatal"]).optional(),
  MAIL_FROM: z.email().optional(),
  // `NEXTAUTH_*` are the undocumented backward-compatible alias for `BETTER_AUTH_*` (ENG-2599);
  // lib/constants.ts resolves the pair and explains why the alias is permanent.
  //
  // `ZOptionalNonEmptyString`, not `z.string().optional()`: a blank value has to normalize to
  // *unset* so it falls through to the other variable. `.env.example` ships these keys empty, and an
  // empty secret is not "no secret" — it is a falsy one, which Better Auth silently replaces with
  // its own hardcoded default. `assertAuthRuntimeConfiguration` then refuses to start if neither is
  // actually set, so blank fails loudly at boot instead of quietly at the first invite.
  NEXTAUTH_URL: z.url().optional(),
  NEXTAUTH_SECRET: ZOptionalVerbatimSecret,
  // No length floor: Better Auth itself only warns below 32 characters, and a hard failure here
  // would trap an operator renaming a shorter legacy secret — the one fix available to them would be
  // changing its value, which invalidates every session and outstanding token. Warned about at boot
  // instead (`warnOnAuthSecretRisks`).
  BETTER_AUTH_SECRET: ZOptionalVerbatimSecret,
  BETTER_AUTH_URL: z.url().optional(),
  // Comma-separated extra origins. Better Auth reads it from the environment itself; the app reads it
  // too so its cross-origin check trusts exactly what sign-in trusts.
  BETTER_AUTH_TRUSTED_ORIGINS: z.string().optional(),
  MCP_OAUTH_JWKS_URL: ZMcpOauthJwksUrl.optional(),
  MCP_DCR_ALLOWED_REDIRECT_URIS: ZDcrRedirectUriList,
  MCP_CIMD_ALLOWED_CLIENT_IDS: ZCimdClientIdList,
  // Blank is unset: Docker Compose passes `${MCP_CIMD_ENABLED:-}` through as an empty value.
  MCP_CIMD_ENABLED: z.preprocess(emptyStringToUndefined, z.enum(["1", "0"]).optional()),
  MAIL_FROM_NAME: z.string().optional(),
  NOTION_OAUTH_CLIENT_ID: z.string().optional(),
  NOTION_OAUTH_CLIENT_SECRET: z.string().optional(),
  OIDC_CLIENT_ID: z.string().optional(),
  OIDC_CLIENT_SECRET: z.string().optional(),
  OIDC_DISPLAY_NAME: z.string().optional(),
  OIDC_ISSUER: z.string().optional(),
  OIDC_SIGNING_ALGORITHM: z.string().optional(),
  REDIS_TLS_CA: z.string().min(1).optional(),
  REDIS_URL:
    process.env.NODE_ENV === "test"
      ? z.string().optional()
      : z.url("REDIS_URL is required for caching, rate limiting, and audit logging"),
  PASSWORD_HIBP_CHECK_DISABLED: z.enum(["1", "0"]).optional(),
  PASSWORD_RESET_DISABLED: z.enum(["1", "0"]).optional(),
  PASSWORD_RESET_TOKEN_LIFETIME_MINUTES: z.coerce.number().int().min(5).max(120).optional().default(30),
  // Blank counts as unset, so `SETUP_TOKEN=` in an env file has one generated instead of failing boot.
  // Compared as given, never trimmed: leading or trailing whitespace fails boot instead, because the
  // single-line setup field can never send it (a Secret made with `echo` carries a trailing newline).
  // The bounds are shared with the sign-up request schema, so a configured token can always be presented.
  SETUP_TOKEN: z.preprocess(
    emptyStringToUndefined,
    z
      .string()
      .min(SETUP_TOKEN_MIN_LENGTH, {
        error: `SETUP_TOKEN must be at least ${SETUP_TOKEN_MIN_LENGTH} characters (generate one with \`openssl rand -hex 32\`)`,
      })
      .max(SETUP_TOKEN_MAX_LENGTH, {
        error: `SETUP_TOKEN must be at most ${SETUP_TOKEN_MAX_LENGTH} characters`,
      })
      .refine((token) => token.trim() === token, {
        error:
          "SETUP_TOKEN must not start or end with whitespace (a trailing newline from `echo` is a common cause)",
      })
      .refine((token) => !/[\r\n]/.test(token), {
        error: "SETUP_TOKEN must not contain line breaks (the setup form is a single-line field)",
      })
      .optional()
  ),
  PRIVACY_URL: z
    .url()
    .optional()
    .or(z.string().refine((str) => str === "")),
  RATE_LIMITING_DISABLED: z.enum(["1", "0"]).optional(),
  // Set to 1 only when an Envoy Gateway (or equivalent edge limiter) enforces the policies mirrored in
  // modules/core/rate-limit/envoy-rate-limit-coverage.ts: the Helm chart sets it only when the
  // management, webhooks, client, v2 client and storage route families all have a route and a policy.
  ENVOY_RATE_LIMITING_ENABLED: z.enum(["1", "0"]).optional(),
  // Number of reverse proxies in front of the app whose X-Forwarded-For entries can be believed.
  // Unset falls back to 1 (see TRUSTED_PROXY_HOP_COUNT in lib/constants.ts); an explicit 0 trusts no
  // forwarding header at all. See resolveClientIp in lib/utils/client-ip.ts.
  // Preprocessed because `z.coerce.number()` turns "" into 0, and 0 is a *valid* value here (the
  // explicit "trust nothing" opt-out) rather than something `.min()` would reject. A deployment that
  // renders the variable empty when unset — the common docker-compose / Helm shape — would otherwise
  // silently opt out of trusting any forwarding header, collapsing every request into one rate-limit
  // bucket. The neighbouring numeric vars only fail loudly on "" because their minimums exceed 0.
  TRUSTED_PROXY_HOP_COUNT: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(0).max(10).optional()
  ),
  TELEMETRY_DISABLED: z.enum(["1", "0"]).optional(),
  S3_ACCESS_KEY: z.string().optional(),
  S3_BUCKET_NAME: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_ENDPOINT_URL: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.enum(["1", "0"]).optional(),
  SAML_DATABASE_URL: z.string().optional(),
  SENTRY_DSN: z.string().optional(),
  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  ...ZSesConfigurationEnv.shape,
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.string().min(1).optional(),
  SMTP_SECURE_ENABLED: z.enum(["1", "0"]).optional(),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  SMTP_AUTHENTICATED: z.enum(["1", "0"]).optional(),
  SMTP_REJECT_UNAUTHORIZED_TLS: z.enum(["1", "0"]).optional(),
  SMTP_REQUIRE_TLS: z.enum(["1", "0"]).optional(),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PUBLISHABLE_KEY: z.string().optional(),
  PUBLIC_URL: z
    .url()
    .refine(
      (url) => {
        try {
          const parsed = new URL(url);
          return parsed.host && parsed.host.length > 0;
        } catch {
          return false;
        }
      },
      {
        error: "PUBLIC_URL must be a valid URL with a proper host (e.g., https://example.com)",
      }
    )
    .optional(),
  TERMS_URL: z
    .url()
    .optional()
    .or(z.string().refine((str) => str === "")),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  TURNSTILE_SITE_KEY: z.string().optional(),
  RECAPTCHA_SITE_KEY: z.string().optional(),
  RECAPTCHA_SECRET_KEY: z.string().optional(),
  WEBAPP_URL: z.url().optional(),
  UNSPLASH_ACCESS_KEY: z.string().optional(),
  NODE_ENV: z.enum(["development", "production", "test"]).optional(),
  PROMETHEUS_EXPORTER_PORT: z.string().optional(),
  // ADR 0130, 0132: how the container runs its backend, and which API route groups the API server answers.
  // The names are checked where they are used (server/config.ts), so the two cannot drift.
  FORMBRICKS_SERVER_MODE: z.enum(["single", "split"]).optional(),
  // Set by the API server on the Next.js process it starts (split mode). Not a setting.
  FORMBRICKS_BEHIND_API_SERVER: z.literal("1").optional(),
  FORMBRICKS_API_ROUTE_GROUPS: z.string().optional(),
  KEEP_ALIVE_TIMEOUT: z.coerce.number().int().positive().optional(),
  PROMETHEUS_ENABLED: z.enum(["1", "0"]).optional(),
  USER_MANAGEMENT_MINIMUM_ROLE: z.enum(["owner", "manager", "disabled"]).optional(),
  AUDIT_LOG_ENABLED: z.enum(["1", "0"]).optional(),
  EMAIL_SEND_AUDIT_ENABLED: z.enum(["1", "0"]).optional(),
  EMAIL_SEND_AUDIT_BUCKET: z.string().min(1).optional(),
  EMAIL_SEND_AUDIT_KMS_KEY_ARN: z.string().min(1).optional(),
  EMAIL_SEND_AUDIT_HMAC_KEY_ARN: z.string().min(1).optional(),
  AUDIT_LOG_GET_USER_IP: z.enum(["1", "0"]).optional(),
  SESSION_MAX_AGE: z
    .string()
    .transform((val) => Number.parseInt(val, 10))
    .optional(),
  SENTRY_ENVIRONMENT: z.string().optional(),
  SURVEY_SCHEDULING_TIME_ZONE: ZSurveySchedulingTimeZone.optional().default("Europe/Berlin"),
  SURVEY_SCHEDULING_LOCAL_HOUR: ZSurveySchedulingLocalHour.optional().default(0),
  SURVEY_SCHEDULING_LOCAL_MINUTE: ZSurveySchedulingLocalMinute.optional().default(0),
  // Online upgrade settings.
  FORMBRICKS_DEPLOYMENT_ID: z.string().min(1).optional(),
  MIGRATE_DATABASE_URL: z.string().optional(),
  FORMBRICKS_UPGRADE_MODE: z.enum(["online", "maintenance"]).optional(),
  // "1" disables visibility mutations; stored restrictions remain enforced.
  SURVEY_VISIBILITY_FORCE_DISABLED: z.enum(["1", "0"]).optional(),
  // ENG-3282: most surveys one workspace may hold (archived included). Unset means 10,000.
  SURVEY_WORKSPACE_LIMIT: z.coerce.number().int().positive().optional(),
  // ENG-7865: live app surveys the client environment endpoint sends per workspace. Only older SDKs
  // read that endpoint; SDK Core reads the Targeting list (ADR 0101).
  // Preprocessed so a variable rendered empty (the common docker-compose shape) means unset, not 0.
  SDK_SURVEY_LIMIT: z.preprocess(
    emptyStringToUndefined,
    z.coerce
      .number({ error: SDK_SURVEY_LIMIT_ERROR })
      .int({ error: SDK_SURVEY_LIMIT_ERROR })
      .min(1, { error: SDK_SURVEY_LIMIT_ERROR })
      .max(150, { error: SDK_SURVEY_LIMIT_ERROR })
      .optional()
      .default(30)
  ),
};

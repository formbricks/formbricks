import { ORIGINAL_ENV, setTestEnv } from "./__mocks__/env-fixtures";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SETUP_TOKEN_MAX_LENGTH, SETUP_TOKEN_MIN_LENGTH } from "@formbricks/types/instance";

describe("env", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  test.each([undefined, "", "   "])("defaults the AI timeout multiplier for %j", async (value) => {
    setTestEnv({ AI_TIMEOUT_MULTIPLIER: value });
    const { env } = await import("./env");
    expect(env.AI_TIMEOUT_MULTIPLIER).toBe(1);
  });

  test.each(["1", "1.5", "3", "10"])("accepts AI timeout multiplier %s", async (value) => {
    setTestEnv({ AI_TIMEOUT_MULTIPLIER: value });
    const { env } = await import("./env");
    expect(env.AI_TIMEOUT_MULTIPLIER).toBe(Number(value));
  });

  test.each(["0", "-1", "0.99", "10.01", "NaN", "Infinity", "-Infinity", "abc"])(
    "rejects invalid AI timeout multiplier %s",
    async (value) => {
      setTestEnv({ AI_TIMEOUT_MULTIPLIER: value });
      await expect(import("./env")).rejects.toThrow("AI_TIMEOUT_MULTIPLIER");
    }
  );

  test("allows SES tagging to remain disabled for ordinary SMTP", async () => {
    setTestEnv();
    const { env } = await import("./env");
    expect(env.SES_CONFIGURATION_SET).toBeUndefined();
    expect(env.SES_EMAIL_ENVIRONMENT).toBeUndefined();
  });

  test("accepts a complete SES tagging configuration", async () => {
    setTestEnv({ SES_CONFIGURATION_SET: "formbricks-email-config", SES_EMAIL_ENVIRONMENT: "production_eu" });
    const { env } = await import("./env");
    expect(env.SES_CONFIGURATION_SET).toBe("formbricks-email-config");
    expect(env.SES_EMAIL_ENVIRONMENT).toBe("production_eu");
  });

  test("keeps email send auditing disabled by default", async () => {
    setTestEnv();
    const { env } = await import("./env");
    expect(env.EMAIL_SEND_AUDIT_ENABLED).toBeUndefined();
  });

  test("accepts email send auditing with EU storage and recipient HMAC configured", async () => {
    setTestEnv({
      SES_CONFIGURATION_SET: "formbricks-email-config",
      SES_EMAIL_ENVIRONMENT: "production_eu",
      EMAIL_SEND_AUDIT_ENABLED: "1",
      EMAIL_SEND_AUDIT_BUCKET: "private-audit-bucket",
      EMAIL_SEND_AUDIT_KMS_KEY_ARN: "content-key",
      EMAIL_SEND_AUDIT_HMAC_KEY_ARN: "recipient-key",
    });
    const { env } = await import("./env");
    expect(env.EMAIL_SEND_AUDIT_ENABLED).toBe("1");
  });

  test.each(["EMAIL_SEND_AUDIT_BUCKET", "EMAIL_SEND_AUDIT_KMS_KEY_ARN", "EMAIL_SEND_AUDIT_HMAC_KEY_ARN"])(
    "rejects enabled auditing without %s",
    async (missingKey) => {
      setTestEnv({
        SES_CONFIGURATION_SET: "formbricks-email-config",
        SES_EMAIL_ENVIRONMENT: "staging",
        EMAIL_SEND_AUDIT_ENABLED: "1",
        EMAIL_SEND_AUDIT_BUCKET: "private-audit-bucket",
        EMAIL_SEND_AUDIT_KMS_KEY_ARN: "content-key",
        EMAIL_SEND_AUDIT_HMAC_KEY_ARN: "recipient-key",
        [missingKey]: undefined,
      });
      await expect(import("./env")).rejects.toThrow(missingKey);
    }
  );

  test("rejects email send auditing outside EU production and staging", async () => {
    setTestEnv({
      SES_CONFIGURATION_SET: "formbricks-email-config",
      SES_EMAIL_ENVIRONMENT: "production_ksa",
      EMAIL_SEND_AUDIT_ENABLED: "1",
      EMAIL_SEND_AUDIT_BUCKET: "private-audit-bucket",
      EMAIL_SEND_AUDIT_KMS_KEY_ARN: "content-key",
      EMAIL_SEND_AUDIT_HMAC_KEY_ARN: "recipient-key",
    });
    await expect(import("./env")).rejects.toThrow("EMAIL_SEND_AUDIT_ENABLED");
  });

  test.each([{ SES_CONFIGURATION_SET: "formbricks-email-config" }, { SES_EMAIL_ENVIRONMENT: "staging" }])(
    "rejects incomplete SES tagging configuration %j",
    async (configuration) => {
      setTestEnv(configuration);
      await expect(import("./env")).rejects.toThrow(/SES_CONFIGURATION_SET|SES_EMAIL_ENVIRONMENT/);
    }
  );

  test.each(["production, email_type=invite", "staging\r\nX-Injected: value", "staging eu", "a".repeat(65)])(
    "rejects unsafe SES environment labels %j",
    async (label) => {
      setTestEnv({ SES_CONFIGURATION_SET: "formbricks-email-config", SES_EMAIL_ENVIRONMENT: label });
      await expect(import("./env")).rejects.toThrow("SES_EMAIL_ENVIRONMENT");
    }
  );

  test.each(["config,other", "config\r\nX-Injected: value", "a".repeat(65)])(
    "rejects unsafe SES configuration set names %j",
    async (name) => {
      setTestEnv({ SES_CONFIGURATION_SET: name, SES_EMAIL_ENVIRONMENT: "staging" });
      await expect(import("./env")).rejects.toThrow("SES_CONFIGURATION_SET");
    }
  );

  test("allows ambient DEBUG values from external tooling", async () => {
    setTestEnv({
      DEBUG: "pnpm:*",
    });

    const { env } = await import("./env");

    expect(env.DEBUG).toBe("pnpm:*");
  });

  test("uses the default password reset token lifetime when env var is not set", async () => {
    setTestEnv({
      PASSWORD_RESET_TOKEN_LIFETIME_MINUTES: undefined,
    });

    const { env } = await import("./env");
    expect(env.PASSWORD_RESET_TOKEN_LIFETIME_MINUTES).toBe(30);
  });

  test("uses the configured password reset token lifetime", async () => {
    setTestEnv({
      PASSWORD_RESET_TOKEN_LIFETIME_MINUTES: "45",
    });

    const { env } = await import("./env");

    expect(env.PASSWORD_RESET_TOKEN_LIFETIME_MINUTES).toBe(45);
  });

  test("treats a blank SETUP_TOKEN as unset", async () => {
    setTestEnv({ SETUP_TOKEN: "" });
    const { env } = await import("./env");
    expect(env.SETUP_TOKEN).toBeUndefined();
  });

  test("accepts a SETUP_TOKEN at both bounds", async () => {
    for (const token of ["t".repeat(SETUP_TOKEN_MIN_LENGTH), "t".repeat(SETUP_TOKEN_MAX_LENGTH)]) {
      vi.resetModules();
      setTestEnv({ SETUP_TOKEN: token });
      const { env } = await import("./env");
      expect(env.SETUP_TOKEN).toBe(token);
    }
  });

  test("refuses a SETUP_TOKEN shorter than the minimum", async () => {
    setTestEnv({ SETUP_TOKEN: "t".repeat(SETUP_TOKEN_MIN_LENGTH - 1) });
    await expect(import("./env")).rejects.toThrow("SETUP_TOKEN");
  });

  test("refuses a SETUP_TOKEN longer than the maximum", async () => {
    setTestEnv({ SETUP_TOKEN: "t".repeat(SETUP_TOKEN_MAX_LENGTH + 1) });
    await expect(import("./env")).rejects.toThrow("SETUP_TOKEN");
  });

  // The single-line setup field can never send it, so the instance could not be set up.
  test.each([
    ["a trailing newline", `${"t".repeat(SETUP_TOKEN_MIN_LENGTH)}\n`],
    ["a leading space", ` ${"t".repeat(SETUP_TOKEN_MIN_LENGTH)}`],
  ])("refuses a SETUP_TOKEN with %s", async (_label, token) => {
    setTestEnv({ SETUP_TOKEN: token });
    await expect(import("./env")).rejects.toThrow("whitespace");
  });

  test.each(["\n", "\r"])("refuses a SETUP_TOKEN with a line break inside (%j)", async (lineBreak) => {
    setTestEnv({ SETUP_TOKEN: `${"t".repeat(SETUP_TOKEN_MIN_LENGTH)}${lineBreak}${"t".repeat(8)}` });
    await expect(import("./env")).rejects.toThrow("line breaks");
  });

  test("uses the default invite rate limit when env var is not set", async () => {
    setTestEnv({
      INVITE_RATE_LIMIT_PER_24_HOURS: undefined,
    });

    const { env } = await import("./env");

    expect(env.INVITE_RATE_LIMIT_PER_24_HOURS).toBe(50);
  });

  test("uses the configured invite rate limit", async () => {
    setTestEnv({
      INVITE_RATE_LIMIT_PER_24_HOURS: "250",
    });

    const { env } = await import("./env");

    expect(env.INVITE_RATE_LIMIT_PER_24_HOURS).toBe(250);
  });

  test.each(["0", "1.5", "invalid"])("rejects invalid invite rate limit %s", async (limit) => {
    setTestEnv({
      INVITE_RATE_LIMIT_PER_24_HOURS: limit,
    });

    await expect(import("./env")).rejects.toThrow("INVITE_RATE_LIMIT_PER_24_HOURS");
  });

  test("boots with the Webhook trigger quotas unset and uses their defaults", async () => {
    setTestEnv({
      WORKFLOW_WEBHOOK_DAILY_RUN_LIMIT: undefined,
      WORKFLOW_WEBHOOK_ORG_CALLS_PER_MINUTE: undefined,
      DANGEROUSLY_ALLOW_WORKFLOW_PLAIN_HTTP: undefined,
      DANGEROUSLY_ALLOW_WORKFLOW_INTERNAL_URLS: undefined,
    });

    const { env } = await import("./env");

    expect(env.WORKFLOW_WEBHOOK_DAILY_RUN_LIMIT).toBe(10_000);
    expect(env.WORKFLOW_WEBHOOK_ORG_CALLS_PER_MINUTE).toBe(300);
    expect(env.DANGEROUSLY_ALLOW_WORKFLOW_PLAIN_HTTP).toBeUndefined();
    expect(env.DANGEROUSLY_ALLOW_WORKFLOW_INTERNAL_URLS).toBeUndefined();
  });

  test("raises the Webhook trigger quotas when configured", async () => {
    setTestEnv({
      WORKFLOW_WEBHOOK_DAILY_RUN_LIMIT: "50000",
      WORKFLOW_WEBHOOK_ORG_CALLS_PER_MINUTE: "1200",
    });

    const { env } = await import("./env");

    expect(env.WORKFLOW_WEBHOOK_DAILY_RUN_LIMIT).toBe(50_000);
    expect(env.WORKFLOW_WEBHOOK_ORG_CALLS_PER_MINUTE).toBe(1200);
  });

  test.each(["WORKFLOW_WEBHOOK_DAILY_RUN_LIMIT", "WORKFLOW_WEBHOOK_ORG_CALLS_PER_MINUTE"])(
    "rejects a %s below one",
    async (name) => {
      setTestEnv({ [name]: "0" });

      await expect(import("./env")).rejects.toThrow(name);
    }
  );

  test("boots with the workflow run retention period unset and keeps run content for 90 days", async () => {
    setTestEnv({ WORKFLOW_RUN_DATA_RETENTION_DAYS: undefined });

    const { env } = await import("./env");

    expect(env.WORKFLOW_RUN_DATA_RETENTION_DAYS).toBe(90);
  });

  test("reads a configured workflow run retention period", async () => {
    setTestEnv({ WORKFLOW_RUN_DATA_RETENTION_DAYS: "30" });

    const { env } = await import("./env");

    expect(env.WORKFLOW_RUN_DATA_RETENTION_DAYS).toBe(30);
  });

  test.each(["0", "-1", "1.5", "ninety", "3651"])(
    "rejects a workflow run retention period of %s",
    async (days) => {
      setTestEnv({ WORKFLOW_RUN_DATA_RETENTION_DAYS: days });

      await expect(import("./env")).rejects.toThrow("WORKFLOW_RUN_DATA_RETENTION_DAYS");
    }
  );

  test("boots with the workflow run queue settings unset and uses their defaults", async () => {
    setTestEnv({
      WORKFLOW_RUN_WORKER_CONCURRENCY: undefined,
      WORKFLOW_RUN_ORG_CONCURRENCY: undefined,
      WORKFLOW_RUN_TIME_LIMIT_MS: undefined,
      WORKFLOW_HTTP_REQUEST_TIMEOUT_MS: undefined,
    });

    const { env } = await import("./env");

    expect(env.WORKFLOW_RUN_WORKER_CONCURRENCY).toBe(5);
    expect(env.WORKFLOW_RUN_ORG_CONCURRENCY).toBe(5);
    expect(env.WORKFLOW_RUN_TIME_LIMIT_MS).toBe(300_000);
    expect(env.WORKFLOW_HTTP_REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  // The edges of each accepted range (spec 5.5, "Settings"), then the first value past each edge.
  test.each([
    ["WORKFLOW_RUN_WORKER_CONCURRENCY", "1", 1],
    ["WORKFLOW_RUN_WORKER_CONCURRENCY", "50", 50],
    ["WORKFLOW_RUN_ORG_CONCURRENCY", "1", 1],
    ["WORKFLOW_RUN_ORG_CONCURRENCY", "1000", 1000],
    ["WORKFLOW_RUN_TIME_LIMIT_MS", "10000", 10_000],
    ["WORKFLOW_RUN_TIME_LIMIT_MS", "3600000", 3_600_000],
    ["WORKFLOW_HTTP_REQUEST_TIMEOUT_MS", "1000", 1_000],
    ["WORKFLOW_HTTP_REQUEST_TIMEOUT_MS", "120000", 120_000],
  ])("accepts %s=%s", async (name, value, expected) => {
    setTestEnv({ [name]: value });

    const { env } = await import("./env");

    expect(env[name as keyof typeof env]).toBe(expected);
  });

  test.each([
    ["WORKFLOW_RUN_WORKER_CONCURRENCY", "0"],
    ["WORKFLOW_RUN_WORKER_CONCURRENCY", "51"],
    ["WORKFLOW_RUN_WORKER_CONCURRENCY", "2.5"],
    ["WORKFLOW_RUN_ORG_CONCURRENCY", "0"],
    ["WORKFLOW_RUN_ORG_CONCURRENCY", "1001"],
    ["WORKFLOW_RUN_TIME_LIMIT_MS", "9999"],
    ["WORKFLOW_RUN_TIME_LIMIT_MS", "3600001"],
    ["WORKFLOW_HTTP_REQUEST_TIMEOUT_MS", "999"],
    ["WORKFLOW_HTTP_REQUEST_TIMEOUT_MS", "120001"],
    ["WORKFLOW_HTTP_REQUEST_TIMEOUT_MS", "thirty"],
  ])("refuses %s=%s", async (name, value) => {
    setTestEnv({ [name]: value });

    await expect(import("./env")).rejects.toThrow(name);
  });

  test("includes the failing field name and validation message in thrown errors", async () => {
    setTestEnv({
      ENCRYPTION_KEY: undefined,
    });

    await expect(import("./env")).rejects.toThrow(/ENCRYPTION_KEY[\s\S]*expected string/);
  });

  test("fails to load when the password reset token lifetime is not an integer", async () => {
    setTestEnv({
      PASSWORD_RESET_TOKEN_LIFETIME_MINUTES: "30minutes",
    });

    await expect(import("./env")).rejects.toThrow("Invalid environment variables");
  });

  test("fails to load when the password reset token lifetime is out of range", async () => {
    setTestEnv({
      PASSWORD_RESET_TOKEN_LIFETIME_MINUTES: "121",
    });

    await expect(import("./env")).rejects.toThrow("Invalid environment variables");
  });

  test("allows enabling DEBUG_SHOW_RESET_LINK", async () => {
    setTestEnv({
      DEBUG_SHOW_RESET_LINK: "1",
    });

    const { env } = await import("./env");

    expect(env.DEBUG_SHOW_RESET_LINK).toBe("1");
  });

  test.each(["http://formbricks:3000/api/auth/jwks", "https://auth.example.com/internal/jwks?version=1"])(
    "accepts MCP OAuth JWKS URL %s",
    async (jwksUrl) => {
      setTestEnv({ MCP_OAUTH_JWKS_URL: jwksUrl });

      const { env } = await import("./env");

      expect(env.MCP_OAUTH_JWKS_URL).toBe(jwksUrl);
    }
  );

  test.each([
    "ftp://formbricks/api/auth/jwks",
    "http://user:password@formbricks:3000/api/auth/jwks",
    "http://formbricks:3000/api/auth/jwks#key",
  ])("rejects unsafe MCP OAuth JWKS URL %s", async (jwksUrl) => {
    setTestEnv({ MCP_OAUTH_JWKS_URL: jwksUrl });

    await expect(import("./env")).rejects.toThrow("MCP_OAUTH_JWKS_URL");
  });

  test.each(["", "  ", " , "])(
    "treats a blank MCP_DCR_ALLOWED_REDIRECT_URIS (%j) as unset",
    async (value) => {
      setTestEnv({ MCP_DCR_ALLOWED_REDIRECT_URIS: value });

      const { env } = await import("./env");

      expect(env.MCP_DCR_ALLOWED_REDIRECT_URIS).toBeUndefined();
    }
  );

  test("parses MCP_DCR_ALLOWED_REDIRECT_URIS as a trimmed comma-separated list", async () => {
    setTestEnv({
      MCP_DCR_ALLOWED_REDIRECT_URIS:
        " https://client.example.com/oauth/callback ,https://other.example.org/cb?tenant=1,",
    });

    const { env } = await import("./env");

    expect(env.MCP_DCR_ALLOWED_REDIRECT_URIS).toEqual([
      "https://client.example.com/oauth/callback",
      "https://other.example.org/cb?tenant=1",
    ]);
  });
});

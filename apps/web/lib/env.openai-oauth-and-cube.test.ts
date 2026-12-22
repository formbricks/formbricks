import { ORIGINAL_ENV, setTestEnv } from "./__mocks__/env-fixtures";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { isSecureCredentialUrl } from "@formbricks/ai";

describe("env", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  describe("OpenAI-compatible OAuth2 client-credentials mode", () => {
    const oauthEnv = {
      AI_PROVIDER: "openai-compatible",
      AI_MODEL: "gateway-model",
      AI_OPENAI_COMPATIBLE_BASE_URL: "https://gateway.example.internal/v1",
      AI_OPENAI_COMPATIBLE_AUTH_MODE: "oauth2-client-credentials",
      AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: "https://gateway.example.internal/oauth/token",
      AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_ID: "test-client",
      AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_SECRET: "secret-sentinel",
      AI_OPENAI_COMPATIBLE_API_KEY: undefined,
    };

    const loadError = async (): Promise<string> => {
      const error = await import("./env").then(
        () => undefined,
        (caught: unknown) => caught
      );
      expect(error).toBeInstanceOf(Error);
      return (error as Error).message;
    };

    test("loads a complete oauth configuration", async () => {
      setTestEnv({
        ...oauthEnv,
        AI_OPENAI_COMPATIBLE_OAUTH_SCOPE: "llm.invoke",
        AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE: "post",
        AI_OPENAI_COMPATIBLE_OAUTH_EXTRA_PARAMS_JSON: JSON.stringify({ audience: "https://gateway" }),
      });

      const { env } = await import("./env");

      expect(env.AI_OPENAI_COMPATIBLE_AUTH_MODE).toBe("oauth2-client-credentials");
      expect(env.AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_SECRET).toBe("secret-sentinel");
    });

    test("names the missing client secret", async () => {
      setTestEnv({ ...oauthEnv, AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_SECRET: undefined });

      await expect(import("./env")).rejects.toThrow("AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_SECRET");
    });

    test.each([
      ["a non-http scheme", "ftp://idp.example/token"],
      ["a plain-http token endpoint off loopback", "http://idp.example.internal/oauth/token"],
    ])("names a bad token URL (%s) without echoing the secret", async (_label, tokenUrl) => {
      setTestEnv({ ...oauthEnv, AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: tokenUrl });

      const message = await loadError();

      expect(message).toContain("AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL");
      expect(message).not.toContain("secret-sentinel");
    });

    // env.ts mirrors the package predicate rather than importing it (see the comment there); this is
    // what keeps the two from drifting apart.
    test.each([
      "https://idp.example.internal/oauth/token",
      "http://localhost:8765/oauth/token",
      "http://127.0.0.1:8765/oauth/token",
      "http://[::1]:8765/oauth/token",
      "http://idp.localhost/oauth/token",
      "http://idp.example.internal/oauth/token",
      "ftp://idp.example.internal/oauth/token",
      "not-a-url",
    ])("agrees with @formbricks/ai on whether %s may carry the client secret", async (tokenUrl) => {
      setTestEnv({ ...oauthEnv, AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: tokenUrl });

      const accepted = await import("./env").then(
        () => true,
        () => false
      );

      expect(accepted).toBe(isSecureCredentialUrl(tokenUrl));
    });

    test("rejects a plain-http base URL off loopback in oauth mode, naming the variable", async () => {
      setTestEnv({ ...oauthEnv, AI_OPENAI_COMPATIBLE_BASE_URL: "http://gateway.example.internal/v1" });

      const message = await loadError();

      expect(message).toContain("AI_OPENAI_COMPATIBLE_BASE_URL");
      expect(message).not.toContain("secret-sentinel");
    });

    test("accepts a plain-http base URL on loopback in oauth mode", async () => {
      setTestEnv({ ...oauthEnv, AI_OPENAI_COMPATIBLE_BASE_URL: "http://localhost:8765/v1" });

      const { env } = await import("./env");

      expect(env.AI_OPENAI_COMPATIBLE_BASE_URL).toBe("http://localhost:8765/v1");
    });

    test("accepts a plain-http token endpoint on loopback for local development", async () => {
      setTestEnv({ ...oauthEnv, AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: "http://localhost:8765/oauth/token" });

      const { env } = await import("./env");

      expect(env.AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL).toBe("http://localhost:8765/oauth/token");
    });

    test.each([
      ["AI_OPENAI_COMPATIBLE_AUTH_MODE", { AI_OPENAI_COMPATIBLE_AUTH_MODE: "oauth2" }],
      ["AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE", { AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE: "header" }],
      [
        "AI_OPENAI_COMPATIBLE_OAUTH_EXTRA_PARAMS_JSON",
        { AI_OPENAI_COMPATIBLE_OAUTH_EXTRA_PARAMS_JSON: "[]" },
      ],
      ["AI_OPENAI_COMPATIBLE_API_KEY", { AI_OPENAI_COMPATIBLE_API_KEY: "static-key" }],
    ])("rejects an invalid %s", async (field, overrides) => {
      setTestEnv({ ...oauthEnv, ...overrides });

      await expect(import("./env")).rejects.toThrow(field);
    });

    test("ignores stray oauth variables in api-key mode", async () => {
      setTestEnv({
        ...oauthEnv,
        AI_OPENAI_COMPATIBLE_AUTH_MODE: undefined,
        AI_OPENAI_COMPATIBLE_API_KEY: "static-key",
        AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: "not-a-url",
        AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE: "header",
      });

      const { env } = await import("./env");

      expect(env.AI_OPENAI_COMPATIBLE_API_KEY).toBe("static-key");
    });
  });

  test("uses the configured Cube environment variables", async () => {
    setTestEnv();
    const { env } = await import("./env");

    expect(env.CUBEJS_API_URL).toBe("https://cube.formbricks.local");
    expect(env.CUBEJS_API_SECRET).toBe("cube-secret");
  });

  test("accepts Cube JWT issuer and audience configuration", async () => {
    setTestEnv({
      CUBEJS_JWT_AUDIENCE: "formbricks-cube",
      CUBEJS_JWT_ISSUER: "formbricks-web",
    });

    const { env } = await import("./env");

    expect(env.CUBEJS_JWT_AUDIENCE).toBe("formbricks-cube");
    expect(env.CUBEJS_JWT_ISSUER).toBe("formbricks-web");
  });

  test("fails to load when the Cube API secret is missing", async () => {
    setTestEnv({
      CUBEJS_API_SECRET: undefined,
    });

    await expect(import("./env")).rejects.toThrow("Invalid environment variables");
  });

  test("fails to load when the Cube API secret is empty", async () => {
    setTestEnv({
      CUBEJS_API_SECRET: "",
    });

    await expect(import("./env")).rejects.toThrow("Invalid environment variables");
  });

  test("fails to load when the Cube API URL is missing", async () => {
    setTestEnv({
      CUBEJS_API_URL: undefined,
    });

    await expect(import("./env")).rejects.toThrow("Invalid environment variables");
  });

  test("fails to load when the Cube API URL is empty", async () => {
    setTestEnv({
      CUBEJS_API_URL: "",
    });

    await expect(import("./env")).rejects.toThrow("Invalid environment variables");
  });

  test("fails to load when the Cube API URL is invalid", async () => {
    setTestEnv({
      CUBEJS_API_URL: "not-a-url",
      CUBEJS_API_SECRET: "cube-secret",
    });

    await expect(import("./env")).rejects.toThrow("Invalid environment variables");
  });

  test("uses the default survey scheduling configuration when env vars are not set", async () => {
    setTestEnv({
      SURVEY_SCHEDULING_LOCAL_HOUR: undefined,
      SURVEY_SCHEDULING_LOCAL_MINUTE: undefined,
      SURVEY_SCHEDULING_TIME_ZONE: undefined,
    });

    const { env } = await import("./env");

    expect(env.SURVEY_SCHEDULING_TIME_ZONE).toBe("Europe/Berlin");
    expect(env.SURVEY_SCHEDULING_LOCAL_HOUR).toBe(0);
    expect(env.SURVEY_SCHEDULING_LOCAL_MINUTE).toBe(0);
  });

  test("uses the configured survey scheduling configuration", async () => {
    setTestEnv({
      SURVEY_SCHEDULING_LOCAL_HOUR: "18",
      SURVEY_SCHEDULING_LOCAL_MINUTE: "45",
      SURVEY_SCHEDULING_TIME_ZONE: "America/New_York",
    });

    const { env } = await import("./env");

    expect(env.SURVEY_SCHEDULING_TIME_ZONE).toBe("America/New_York");
    expect(env.SURVEY_SCHEDULING_LOCAL_HOUR).toBe(18);
    expect(env.SURVEY_SCHEDULING_LOCAL_MINUTE).toBe(45);
  });

  test("fails to load when the survey scheduling timezone is invalid", async () => {
    setTestEnv({
      SURVEY_SCHEDULING_TIME_ZONE: "Mars/OlympusMons",
    });

    await expect(import("./env")).rejects.toThrow("Invalid environment variables");
  });

  test("fails to load when the survey scheduling hour is out of range", async () => {
    setTestEnv({
      SURVEY_SCHEDULING_LOCAL_HOUR: "24",
    });

    await expect(import("./env")).rejects.toThrow("Invalid environment variables");
  });

  test("fails to load when the survey scheduling minute is out of range", async () => {
    setTestEnv({
      SURVEY_SCHEDULING_LOCAL_MINUTE: "60",
    });

    await expect(import("./env")).rejects.toThrow("Invalid environment variables");
  });

  test("fails to load when DEBUG_SHOW_RESET_LINK is invalid", async () => {
    setTestEnv({
      DEBUG_SHOW_RESET_LINK: "true",
    });

    await expect(import("./env")).rejects.toThrow("Invalid environment variables");
  });

  describe("auth secret", () => {
    const BETTER_AUTH_SECRET = "better-auth-secret-at-least-32-chars!";
    const NEXTAUTH_SECRET = "nextauth-secret-at-least-32-characters";

    test.each([
      ["BETTER_AUTH_SECRET only", { BETTER_AUTH_SECRET }],
      ["NEXTAUTH_SECRET only", { NEXTAUTH_SECRET }],
      ["both", { BETTER_AUTH_SECRET, NEXTAUTH_SECRET }],
    ])("starts the server with %s set", async (_label, overrides) => {
      setTestEnv(overrides);
      const { assertAuthRuntimeConfiguration } = await import("./env");

      expect(assertAuthRuntimeConfiguration).not.toThrow();
    });

    test("refuses server startup when neither secret is set", async () => {
      setTestEnv();
      const { assertAuthRuntimeConfiguration } = await import("./env");
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(assertAuthRuntimeConfiguration).toThrow("BETTER_AUTH_SECRET is required");
        // Names the legacy alias too: it is undocumented, but an operator hitting this has to know
        // their existing NEXTAUTH_SECRET would satisfy it.
        expect(log.mock.calls[0][0]).toContain("NEXTAUTH_SECRET");
      } finally {
        log.mockRestore();
      }
    });

    test.each(["", "   "])(
      "treats a blank secret as unset rather than as a secret of length zero (%j)",
      async (blank) => {
        // A blank value is falsy, and Better Auth replaces a falsy secret with its own hardcoded
        // default — so it must normalize to undefined and fall through, not reach `betterAuth()`.
        setTestEnv({ BETTER_AUTH_SECRET: blank, NEXTAUTH_SECRET });
        const { env } = await import("./env");

        expect(env.BETTER_AUTH_SECRET).toBeUndefined();
        expect(env.NEXTAUTH_SECRET).toBe(NEXTAUTH_SECRET);
      }
    );

    test("refuses server startup when the only secret set is blank", async () => {
      setTestEnv({ BETTER_AUTH_SECRET: "" });
      const { assertAuthRuntimeConfiguration } = await import("./env");
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(assertAuthRuntimeConfiguration).toThrow("BETTER_AUTH_SECRET is required");
      } finally {
        log.mockRestore();
      }
    });

    test.each([
      ["a trailing newline", "legacy-secret-value\n"],
      ["a trailing space", "legacy-secret-value "],
      ["a leading space", " legacy-secret-value"],
    ])("keeps a secret carrying %s byte-for-byte", async (_label, secret) => {
      // `.trim()` is a zod TRANSFORM, so trimming here would silently re-key the instance: a value
      // stored by `kubectl create secret --from-file` carries a trailing newline, the chart round-trips
      // it through b64dec, and the instance has been signing with it. Rewriting it on upgrade
      // invalidates every session and every outstanding invite and verification link.
      setTestEnv({ BETTER_AUTH_SECRET: secret });
      const { env } = await import("./env");

      expect(env.BETTER_AUTH_SECRET).toBe(secret);
    });

    test("parses a short secret — the floor is a runtime gate, not a schema rule", async () => {
      // Kept out of the schema so `next build` and CLI imports still work with no secrets in scope.
      setTestEnv({ BETTER_AUTH_SECRET: "short-secret" });
      const { env } = await import("./env");

      expect(env.BETTER_AUTH_SECRET).toBe("short-secret");
    });

    describe("length floor", () => {
      const SHORT = "short-secret";

      test("refuses a short secret on a fresh install (BETTER_AUTH_SECRET alone)", async () => {
        // No migration constraint to protect here, and Better Auth's own sub-32 check is only a warning,
        // so this is the last hard guard before those characters become the HMAC key for everything.
        setTestEnv({ BETTER_AUTH_SECRET: SHORT });
        const { assertAuthRuntimeConfiguration } = await import("./env");
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
          expect(assertAuthRuntimeConfiguration).toThrow("must be at least 32 characters");
          // Points at the escape hatch rather than just refusing.
          expect(log.mock.calls[0][0]).toContain("NEXTAUTH_SECRET");
        } finally {
          log.mockRestore();
        }
      });

      test("accepts a short secret mid-rename (NEXTAUTH_SECRET also set)", async () => {
        // The shape this ticket exists to support: the legacy value copied onto the new name. Forcing a
        // change here would sign everyone out and void outstanding invite and verification links.
        setTestEnv({ BETTER_AUTH_SECRET: SHORT, NEXTAUTH_SECRET: SHORT });
        const { assertAuthRuntimeConfiguration } = await import("./env");

        expect(assertAuthRuntimeConfiguration).not.toThrow();
      });

      test("accepts a short legacy-only secret, which boots today with no floor", async () => {
        setTestEnv({ NEXTAUTH_SECRET: SHORT });
        const { assertAuthRuntimeConfiguration } = await import("./env");

        expect(assertAuthRuntimeConfiguration).not.toThrow();
      });

      test("accepts a 32-character secret on a fresh install", async () => {
        setTestEnv({ BETTER_AUTH_SECRET: "a".repeat(32) });
        const { assertAuthRuntimeConfiguration } = await import("./env");

        expect(assertAuthRuntimeConfiguration).not.toThrow();
      });
    });

    describe("warnOnAuthSecretRisks", () => {
      const loadAndWarn = async () => {
        const { warnOnAuthSecretRisks } = await import("./env");
        const { logger } = await import("@formbricks/logger");
        const warn = vi.spyOn(logger, "warn").mockImplementation(() => logger);
        try {
          warnOnAuthSecretRisks();
          return warn.mock.calls.map((call) => String(call[0]));
        } finally {
          warn.mockRestore();
        }
      };

      test("warns when the two secrets differ only in trailing whitespace", async () => {
        // They are different secrets, and this is the pair most likely to have been created by accident.
        setTestEnv({ BETTER_AUTH_SECRET: `${NEXTAUTH_SECRET}\n`, NEXTAUTH_SECRET });

        const warnings = await loadAndWarn();

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("both set to different values");
      });

      test("warns when both secrets are set to different values", async () => {
        setTestEnv({ BETTER_AUTH_SECRET, NEXTAUTH_SECRET });

        const warnings = await loadAndWarn();

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("both set to different values");
        // Never the values themselves: these go to pino and on to SigNoz.
        expect(warnings[0]).not.toContain(BETTER_AUTH_SECRET);
        expect(warnings[0]).not.toContain(NEXTAUTH_SECRET);
      });

      test("stays silent when both secrets hold the same value", async () => {
        // The correct way to migrate: copy the value across rather than mint a new one.
        setTestEnv({ BETTER_AUTH_SECRET: NEXTAUTH_SECRET, NEXTAUTH_SECRET });

        expect(await loadAndWarn()).toStrictEqual([]);
      });

      test("warns when the resolved secret is shorter than 32 characters", async () => {
        setTestEnv({ NEXTAUTH_SECRET: "short-secret" });

        const warnings = await loadAndWarn();

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("shorter than the recommended 32 characters");
        expect(warnings[0]).not.toContain("short-secret");
      });

      test("stays silent on a single secret of adequate length", async () => {
        setTestEnv({ BETTER_AUTH_SECRET });

        expect(await loadAndWarn()).toStrictEqual([]);
      });
    });
  });
});

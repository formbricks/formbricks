import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/** ENG-7865: `SDK_SURVEY_LIMIT`, the deprecated stopgap for workspaces with more than 30 live app surveys. */

const ORIGINAL_ENV = process.env;

// Only what the schema requires, so nothing from the runner's environment or a local `.env` decides a case.
const setTestEnv = (sdkSurveyLimit: string | undefined) => {
  process.env = {
    NODE_ENV: "test",
    DATABASE_URL: "https://example.com/db",
    ENCRYPTION_KEY: "12345678901234567890123456789012",
    HUB_API_URL: "https://hub.formbricks.local",
    HUB_API_KEY: "test-hub-api-key",
    CUBEJS_API_URL: "https://cube.formbricks.local",
    CUBEJS_API_SECRET: "cube-secret",
    SDK_SURVEY_LIMIT: sdkSurveyLimit,
  };
};

describe("SDK_SURVEY_LIMIT", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  test.each([undefined, ""])("boots with the variable %j and keeps the limit of 30", async (limit) => {
    setTestEnv(limit);

    const { env } = await import("./env");

    expect(env.SDK_SURVEY_LIMIT).toBe(30);
  });

  test.each(["1", "100", "150"])("reads a configured limit of %s", async (limit) => {
    setTestEnv(limit);

    const { env } = await import("./env");

    expect(env.SDK_SURVEY_LIMIT).toBe(Number(limit));
  });

  test.each(["0", "151", "-5", "50.5", "many"])("refuses to boot with a limit of %s", async (limit) => {
    setTestEnv(limit);

    await expect(import("./env")).rejects.toThrow("SDK_SURVEY_LIMIT must be a whole number from 1 to 150");
  });
});

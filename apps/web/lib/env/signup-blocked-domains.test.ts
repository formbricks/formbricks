import { afterEach, describe, expect, test, vi } from "vitest";

const loadSignupDomains = async (cloud: string | undefined, domains: string | undefined) => {
  vi.resetModules();
  vi.stubEnv("IS_FORMBRICKS_CLOUD", cloud);
  vi.stubEnv("SIGNUP_BLOCKED_DOMAINS", domains);
  const { env } = await import("../env");
  return env.SIGNUP_BLOCKED_DOMAINS;
};

describe("SIGNUP_BLOCKED_DOMAINS", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test.each([undefined, "", "  "])("leaves the list empty for %j on Cloud", async (value) => {
    await expect(loadSignupDomains("1", value)).resolves.toEqual([]);
  });

  test.each(["blocked.example..", "*.blocked.example", "example", "user@blocked.example"])(
    "rejects the entire Cloud list when it contains %s",
    async (entry) => {
      await expect(loadSignupDomains("1", `first.example,${entry}`)).rejects.toThrow(
        "SIGNUP_BLOCKED_DOMAINS"
      );
    }
  );

  test.each([undefined, "0"])("ignores even malformed settings when the Cloud flag is %j", async (cloud) => {
    await expect(loadSignupDomains(cloud, "first.example,*.blocked.example")).resolves.toEqual([]);
  });
});

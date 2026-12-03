import { describe, expect, test, vi } from "vitest";
import { AUTH_DISABLED_PATHS } from "./auth-disabled-paths";
import { createAuthRateLimitOptions } from "./auth-rate-limit";
import { createTemplateKeyedRateLimitStorage } from "./rate-limit-template-key";
import { redisSecondaryStorage } from "./secondary-storage";

vi.mock("./rate-limit-template-key", () => ({ createTemplateKeyedRateLimitStorage: vi.fn(() => "storage") }));
vi.mock("./secondary-storage", () => ({ redisSecondaryStorage: { increment: vi.fn() } }));

describe("createAuthRateLimitOptions", () => {
  test("counts in Redis per endpoint template, with the declared paths it is given", () => {
    const declaredPaths = () => ["/sign-in/email"];

    const options = createAuthRateLimitOptions(declaredPaths);

    expect(createTemplateKeyedRateLimitStorage).toHaveBeenCalledWith({
      declaredPaths,
      increment: redisSecondaryStorage.increment,
    });
    expect(options.customStorage).toBe("storage");
    expect(typeof options.enabled).toBe("boolean");
  });

  test("keeps the brute-force limits on the sensitive routes", () => {
    const { customRules } = createAuthRateLimitOptions(() => []);

    expect(customRules).toMatchObject({
      "/sign-in/email": { window: 60, max: 5 },
      "/reset-password": { window: 60, max: 5 },
      "/two-factor/*": { window: 60, max: 5 },
      "/sso-recovery/*": { window: 60, max: 5 },
      "/delete-user": { window: 3600, max: 5 },
      "/delete-user/callback": { window: 60, max: 5 },
      "/oauth2/register": { window: 60, max: 5 },
      "/oauth2/token": { window: 60, max: 20 },
    });
  });
});

describe("AUTH_DISABLED_PATHS", () => {
  test("closes the account-security and client-management routes, each once", () => {
    expect(new Set(AUTH_DISABLED_PATHS).size).toBe(AUTH_DISABLED_PATHS.length);
    expect(AUTH_DISABLED_PATHS).toEqual(
      expect.arrayContaining([
        "/sign-up/email",
        "/change-password",
        "/change-email",
        "/update-user",
        "/two-factor/enable",
        "/two-factor/disable",
        "/oauth2/create-client",
      ])
    );
    expect(AUTH_DISABLED_PATHS).not.toContain("/two-factor/verify-totp");
  });
});

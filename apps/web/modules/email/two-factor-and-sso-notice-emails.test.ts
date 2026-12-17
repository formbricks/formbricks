import { describe, expect, test } from "vitest";
import {
  renderSsoIdentityLinkedEmail,
  renderSsoRecoveryEmail,
  renderTwoFactorChangedEmail,
} from "@formbricks/email";
import enUS from "@/locales/en-US.json";

/** The real en-US copy, so a key the template asks for and the locale lacks shows up as the raw key. */
const t = (key: string, replacements?: Record<string, string>): string => {
  const [namespace, name] = key.split(".") as [keyof typeof enUS, string];
  const template = (enUS[namespace] as Record<string, unknown> | undefined)?.[name];
  if (typeof template !== "string") return key;
  return template.replaceAll(/\{(\w+)\}/g, (match, variable: string) => replacements?.[variable] ?? match);
};

const PROFILE = "https://app.formbricks.com/account/settings/profile";
const RESET = "https://app.formbricks.com/auth/forgot-password";

/** Every `emails.*` key a rendered mail failed to resolve, i.e. printed raw. */
const unresolvedKeys = (html: string): string[] => html.match(/emails\.[a-z0-9_]+/g) ?? [];

describe("renderTwoFactorChangedEmail (ENG-1825)", () => {
  const render = (change: "enabled" | "disabled") =>
    renderTwoFactorChangedEmail({
      change,
      securitySettingsLink: PROFILE,
      passwordResetLink: RESET,
      otherSessionsSignedOut: true,
      t,
    });

  test("says 2FA is on, that other devices were signed out, and links settings and a password reset", async () => {
    const html = await render("enabled");

    expect(html).toContain("Two-factor authentication is on");
    expect(html).toContain("We signed you out on all other devices.");
    expect(html).toContain(PROFILE);
    expect(html).toContain(RESET);
    expect(html).not.toContain("Two-factor authentication is off");
    expect(unresolvedKeys(html)).toEqual([]);
  });

  test("leaves out the signed-out line when the other sessions couldn't be signed out", async () => {
    const html = await renderTwoFactorChangedEmail({
      change: "disabled",
      securitySettingsLink: PROFILE,
      passwordResetLink: RESET,
      otherSessionsSignedOut: false,
      t,
    });

    expect(html).toContain("Two-factor authentication is off");
    expect(html).not.toContain("We signed you out on all other devices.");
    expect(unresolvedKeys(html)).toEqual([]);
  });

  test("says 2FA is off, and tells someone who didn't do it to turn it back on", async () => {
    const html = await render("disabled");

    expect(html).toContain("Two-factor authentication is off");
    expect(html).toContain("turn two-factor authentication back on");
    expect(html).not.toContain("Two-factor authentication is on");
    expect(unresolvedKeys(html)).toEqual([]);
  });

  test.each([
    ["enabled", "Contact your administrator."],
    ["disabled", "Contact your administrator, then turn two-factor authentication back on."],
  ] as const)(
    "with password reset off, sends someone who didn't turn 2FA %s to their administrator, not to a reset",
    async (change, advice) => {
      const html = await renderTwoFactorChangedEmail({
        change,
        securitySettingsLink: PROFILE,
        otherSessionsSignedOut: true,
        t,
      });

      expect(html).toContain(advice);
      expect(html).not.toContain("Reset it now");
      expect(html).not.toContain("Reset your password");
      expect(html).not.toContain("forgot-password");
      expect(html).toContain(PROFILE);
      expect(unresolvedKeys(html)).toEqual([]);
    }
  );
});

describe("renderSsoRecoveryEmail (ENG-7420)", () => {
  const link = "https://app.formbricks.com/api/auth/sso-recovery/sign-in?token=abc";

  test("names the provider, says what the link does, and states its real lifetime", async () => {
    const html = await renderSsoRecoveryEmail({
      recoveryLink: link,
      providerName: "Microsoft",
      linkValidityInMinutes: 15,
      t,
    });

    expect(html).toContain("Someone tried to sign in to Formbricks with Microsoft");
    expect(html).toContain("The link works for 15 minutes.");
    expect(html).toContain("ignore this email");
    expect(html).toContain(link);
    expect(html).not.toContain("24 hours");
    expect(html).not.toContain("verify your email");
    expect(unresolvedKeys(html)).toEqual([]);
  });

  test("says one minute, not one minutes", async () => {
    const html = await renderSsoRecoveryEmail({
      recoveryLink: link,
      providerName: "Google",
      linkValidityInMinutes: 1,
      t,
    });

    expect(html).toContain("The link works for 1 minute.");
  });

  test("says less than a minute for a link with under a minute left, never 0 minutes", async () => {
    const html = await renderSsoRecoveryEmail({
      recoveryLink: link,
      providerName: "Google",
      linkValidityInMinutes: 0,
      t,
    });

    expect(html).toContain("The link works for less than a minute.");
    expect(html).not.toContain("0 minutes");
    expect(unresolvedKeys(html)).toEqual([]);
  });
});

describe("renderSsoIdentityLinkedEmail (ENG-7420)", () => {
  test("names the provider that was added and what to do if it wasn't the reader", async () => {
    const html = await renderSsoIdentityLinkedEmail({
      providerName: "GitHub",
      securitySettingsLink: PROFILE,
      t,
    });

    expect(html).toContain("GitHub sign-in added");
    expect(html).toContain("You can now sign in to Formbricks with GitHub.");
    // However the renderer escapes the apostrophe.
    expect(html).toMatch(/If this wasn(?:'|&#x27;|&#39;|&apos;)t you/);
    expect(html).toContain(PROFILE);
    expect(unresolvedKeys(html)).toEqual([]);
  });
});

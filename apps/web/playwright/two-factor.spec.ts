import { type Browser, type BrowserContext, type Locator, type Page, expect } from "@playwright/test";
import { generateSync } from "otplib";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";

/**
 * Two-factor authentication end to end (ENG-1825): turn it on from the profile with codes from a real TOTP
 * generator, sign in with an authenticator code, see a reused code refused, sign in with a backup code, and
 * turn it off with another backup code. Every change signs out the account's other sessions, which a
 * second browser context proves. One journey with `test.step` phases, because each phase needs the state
 * the one before left.
 *
 * The emails sent on each change are checked in the route integration tests: the E2E stack has no mail
 * catcher.
 */

const TOTP_STEP_SECONDS = 30;

/** The authenticator code for `step` steps from now, as the app on a phone would show it. */
const codeAt = (secret: string, step = 0) =>
  generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + step * TOTP_STEP_SECONDS });

/** Types a code into the six digit boxes, starting at the first. */
const typeAuthenticatorCode = async (page: Page, code: string) => {
  await page.getByRole("textbox", { name: "Digit 1 of 6" }).click();
  await page.keyboard.type(code);
};

/** A browser of its own, signed in as the user with only the password: for an account without 2FA. */
const signedInContext = async (
  browser: Browser,
  email: string,
  password: string
): Promise<BrowserContext> => {
  const context = await browser.newContext();
  const response = await context.request.post("/api/auth/sign-in/email", { data: { email, password } });
  expect(response.ok(), `sign-in for the second session failed with HTTP ${response.status()}`).toBe(true);
  return context;
};

/**
 * Whether the context's session still counts, by what its user sees: the profile page, or the login page.
 * Better Auth's own `get-session` can answer from its cookie cache for a few minutes after a revocation;
 * the app checks the session in the database on every request (ENG-1825 spec, "Other sessions").
 */
const hasSession = async (context: BrowserContext) => {
  const probe = await context.newPage();
  try {
    await probe.goto("/account/settings/profile", { waitUntil: "domcontentloaded" });
    return !new URL(probe.url()).pathname.startsWith("/auth/login");
  } finally {
    await probe.close();
  }
};

/** Clicks the 2FA switch until its dialog opens: a click before the page hydrates is dropped. */
const openDialogFromSwitch = async (twoFactorSwitch: Locator, dialog: Locator) => {
  await expect(async () => {
    if (!(await dialog.isVisible())) await twoFactorSwitch.click();
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
};

const openProfile = async (page: Page) => {
  await page.goto("/account/settings/profile", { waitUntil: "domcontentloaded" });
  return page.getByRole("switch", { name: "Two-factor authentication" });
};

/** Signs in through the login form, up to the 2FA challenge. */
const startSignIn = async (page: Page, email: string, password: string) => {
  await page.goto("/auth/login");
  // Retried: a click that lands before the page hydrates is dropped and the form stays closed.
  await clickUntilVisible(
    page.getByRole("button", { name: "Log in with Email" }),
    page.getByPlaceholder("work@email.com")
  );
  await page.getByPlaceholder("work@email.com").fill(email);
  await page.getByPlaceholder("*******").fill(password);
  await page.getByRole("button", { name: "Log in with Email" }).click();
  await expect(page.getByRole("textbox", { name: "Digit 1 of 6" })).toBeVisible();
};

test.describe("Two-factor authentication", () => {
  test("turns on, signs in with an authenticator code or a backup code, and turns off", async ({
    page,
    browser,
    users,
  }) => {
    // Five sign-ins through the login form and two 2FA dialogs; no step waits for the next code.
    test.setTimeout(4 * 60 * 1000);

    const run = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    // The fixture's password is the name.
    const name = `TwoFactor-${run}`;
    const email = `two-factor-${run}@example.com`;
    const user = await users.create({ name, email });
    await user.login();

    const twoFactorSwitch = await openProfile(page);
    test.skip(
      !(await twoFactorSwitch.isVisible({ timeout: 15_000 }).catch(() => false)),
      "The instance's licence doesn't include two-factor authentication."
    );

    let secret = "";
    let backupCodes: string[] = [];

    await test.step("turning 2FA on signs out the other session and shows the backup codes once", async () => {
      const otherSession = await signedInContext(browser, email, name);
      try {
        const dialog = page.getByRole("dialog", { name: "Turn on two-factor authentication" });
        await openDialogFromSwitch(twoFactorSwitch, dialog);
        await dialog.getByLabel("Password", { exact: true }).fill(name);
        await dialog.getByRole("button", { name: "Continue" }).click();

        const key = dialog.getByTestId("two-factor-secret");
        await expect(key).toBeVisible();
        secret = (await key.innerText()).replaceAll(/\s/g, "");
        await expect(dialog.getByTestId("two-factor-qr-code")).toBeVisible();

        await typeAuthenticatorCode(page, codeAt(secret));
        await dialog.getByRole("button", { name: "Turn on" }).click();

        await expect(dialog.getByTestId("two-factor-enabled-notice")).toContainText(email);
        backupCodes = await dialog.getByTestId("backup-code").allInnerTexts();
        expect(backupCodes).toHaveLength(10);
        for (const code of backupCodes) expect(code).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/);

        // 2FA is already on: only "Done" closes the dialog, and only once the codes are saved.
        await page.keyboard.press("Escape");
        await expect(dialog).toBeVisible();
        const done = dialog.getByRole("button", { name: "Done" });
        await expect(done).toBeDisabled();
        await dialog.getByLabel("I saved my backup codes").click();
        await done.click();
        await expect(dialog).toBeHidden();
        // The switch opened the dialog without being its Radix trigger; focus still comes back to it.
        await expect(twoFactorSwitch).toBeFocused();
        await expect(twoFactorSwitch).toBeChecked();

        const stored = await prisma.user.findUniqueOrThrow({
          where: { id: user.id },
          select: { twoFactorEnabled: true, twoFactor: { select: { verified: true } } },
        });
        expect(stored).toEqual({ twoFactorEnabled: true, twoFactor: { verified: true } });

        expect(await hasSession(otherSession)).toBe(false);
        expect(await hasSession(page.context())).toBe(true);
      } finally {
        await otherSession.close();
      }
    });

    // The confirmation used the current step. The next step's code is already accepted (the window is one
    // step either way), so sign-in needn't wait for the phone to move on.
    const signInCode = codeAt(secret, 1);
    // The code stays inside the window until about a minute from now. The reuse check must run before
    // then, or a refusal could be the window running out rather than the reuse check.
    const signInCodeValidUntil = Date.now() + 55_000;

    await test.step("signs in with an authenticator code", async () => {
      const context = await browser.newContext();
      try {
        const signInPage = await context.newPage();
        await startSignIn(signInPage, email, name);
        await typeAuthenticatorCode(signInPage, signInCode);
        await signInPage.getByRole("button", { name: "Submit" }).click();
        await expect(signInPage).not.toHaveURL(/\/auth\/login/);
        expect(await hasSession(context)).toBe(true);
      } finally {
        await context.close();
      }
    });

    await test.step("refuses the same authenticator code a second time", async () => {
      const context = await browser.newContext();
      try {
        const signInPage = await context.newPage();
        await startSignIn(signInPage, email, name);
        await typeAuthenticatorCode(signInPage, signInCode);
        expect(Date.now(), "the code left its window before the reuse check ran").toBeLessThan(
          signInCodeValidUntil
        );
        const verify = signInPage.waitForResponse((response) =>
          response.url().endsWith("/api/auth/two-factor/verify-totp")
        );
        await signInPage.getByRole("button", { name: "Submit" }).click();
        expect((await verify).ok()).toBe(false);
        await expect(signInPage).toHaveURL(/\/auth\/login/);
        expect(await hasSession(context)).toBe(false);
      } finally {
        await context.close();
      }
    });

    const [signInBackupCode, removalBackupCode] = backupCodes;
    // Signed in with a backup code; this session is the one turning 2FA off must sign out.
    const backupCodeSession = await browser.newContext();
    try {
      await test.step("signs in with a backup code, typed in capitals without hyphens", async () => {
        const signInPage = await backupCodeSession.newPage();
        await startSignIn(signInPage, email, name);
        await signInPage.getByRole("button", { name: "Use a backup code" }).click();
        const field = signInPage.getByLabel("Backup code");
        await field.fill(signInBackupCode.replaceAll("-", "").toUpperCase());
        // The field groups what is typed, the way the code was shown.
        await expect(field).toHaveValue(signInBackupCode);
        await signInPage.getByRole("button", { name: "Submit" }).click();
        await expect(signInPage).not.toHaveURL(/\/auth\/login/);
        expect(await hasSession(backupCodeSession)).toBe(true);
      });

      await test.step("a backup code used to sign in can't turn 2FA off; an unused one can", async () => {
        await openProfile(page);
        const dialog = page.getByRole("dialog", { name: "Turn off two-factor authentication" });
        await openDialogFromSwitch(twoFactorSwitch, dialog);
        await dialog.getByLabel("Password", { exact: true }).fill(name);
        // Tab leaves the empty code boxes for the next control instead of cycling inside them.
        await dialog.getByRole("textbox", { name: "Digit 1 of 6" }).focus();
        await page.keyboard.press("Tab");
        const useBackupCode = dialog.getByRole("button", { name: "Use a backup code instead" });
        await expect(useBackupCode).toBeFocused();
        await page.keyboard.press("Enter");

        const field = dialog.getByLabel("Backup code");
        await field.fill(signInBackupCode);
        await dialog.getByRole("button", { name: "Turn off" }).click();
        await expect(
          dialog.getByText("That backup code didn't work. Each backup code works only once.")
        ).toBeVisible();
        await expect(field).toHaveValue("");
        await expect(field).toBeFocused();

        await field.fill(removalBackupCode);
        await dialog.getByRole("button", { name: "Turn off" }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByText("Two-factor authentication is off.", { exact: false })).toBeVisible();
        await expect(twoFactorSwitch).not.toBeChecked();

        const stored = await prisma.user.findUniqueOrThrow({
          where: { id: user.id },
          select: { twoFactorEnabled: true, twoFactorSecret: true, backupCodes: true, twoFactor: true },
        });
        expect(stored).toEqual({
          twoFactorEnabled: false,
          twoFactorSecret: null,
          backupCodes: null,
          twoFactor: null,
        });

        expect(await hasSession(backupCodeSession)).toBe(false);
        expect(await hasSession(page.context())).toBe(true);
      });
    } finally {
      await backupCodeSession.close();
    }
  });
});

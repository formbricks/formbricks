import { type Browser, type BrowserContext, type Locator, type Page, expect } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { generateSync } from "otplib";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { login, requireLicensedFeature } from "./utils/helper";

/**
 * Two-factor authentication end to end (ENG-1825): turn it on from the profile with codes from a real TOTP
 * generator, sign in with an authenticator code, sign in with a backup code, and turn it off with another
 * backup code. Every change signs out the account's other sessions, which a second browser context proves.
 * One journey with `test.step` phases, because each phase needs the state the one before left. Of the
 * dialogs' own behaviour it checks only that focus comes back to the switch when a dialog closes, which
 * only a browser shows.
 *
 * Lower levels cover the rest: the emails sent on each change and a reused authenticator code in the
 * integration tests (the E2E stack has no mail catcher); the backup-code field's formatting in
 * `formatBackupCodeInput`'s unit tests; the code boxes' tab order and pasted codes in `getTabbableIndex`'s
 * and `getPastedCode`'s; and a refused field being emptied and focused once the request settles in
 * `useTwoFactorErrorHandler`'s. Manual QA covers what lives only in the dialog components: Escape not
 * closing the dialog once the backup codes show, "Done" staying disabled until "I saved my backup codes" is
 * ticked, and where focus lands after a paste.
 */

/**
 * 2FA is part of the Enterprise licence (or the free Lite one, which a self-hosted instance only gets by
 * registering). CI always sets a key, and its licence must include 2FA; without one the profile shows a
 * licence tip instead of the switch. Locally a missing key or a licence without 2FA skips the test; in CI
 * either fails it.
 */
const HAS_LICENCE_KEY = Boolean(process.env.ENTERPRISE_LICENSE_KEY);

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
  await login(page, email, password);
  await expect(page.getByRole("textbox", { name: "Digit 1 of 6" })).toBeVisible();
};

test.describe("Two-factor authentication", () => {
  // Skipped only on a local run without a licence key: 2FA is an enterprise feature. CI always runs it,
  // and fails without a licence instead of skipping.
  test.skip(
    !HAS_LICENCE_KEY && !process.env.CI,
    "ENTERPRISE_LICENSE_KEY isn't set, so the instance has no licence that includes two-factor authentication."
  );

  test("turns on, signs in with an authenticator code or a backup code, and turns off", async ({
    page,
    browser,
    users,
  }) => {
    // Four sign-ins and two 2FA dialogs; no step waits for the next code.
    test.setTimeout(4 * 60 * 1000);

    // The fixture's password is the name, so the suffix comes from a CSPRNG.
    const run = `${Date.now()}-${randomBytes(6).toString("hex")}`;
    const name = `TwoFactor-${run}`;
    const email = `two-factor-${run}@example.com`;
    const user = await users.create({ name, email });
    await user.login();

    if (!HAS_LICENCE_KEY)
      throw new Error("CI must set ENTERPRISE_LICENSE_KEY, with a licence that includes 2FA.");
    const twoFactorSwitch = await openProfile(page);
    // The paid upgrade prompt, or the free Lite licence tip a self-hosted instance without a key shows.
    const upgradePrompt = page.getByRole("heading", {
      name: /^(Unlock two-factor authentication|Enable two-factor authentication for free)/,
    });
    await expect(twoFactorSwitch.or(upgradePrompt).first()).toBeVisible({ timeout: 15_000 });
    await requireLicensedFeature(page, twoFactorSwitch, "two-factor authentication", upgradePrompt);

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

        await dialog.getByLabel("I saved my backup codes").click();
        await dialog.getByRole("button", { name: "Done" }).click();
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

    await test.step("signs in with an authenticator code", async () => {
      const context = await browser.newContext();
      try {
        const signInPage = await context.newPage();
        await startSignIn(signInPage, email, name);
        // Generated just before it is typed, so it can't expire on the way. The confirmation used its step;
        // the next step's code is already accepted (the window is one step either way) and is newer than any
        // step accepted so far, so sign-in needn't wait for the phone to move on.
        const signInCode = codeAt(secret, 1);
        // Pasted, the way a password manager fills it, and sent with Enter.
        await signInPage.getByRole("textbox", { name: "Digit 1 of 6" }).fill(signInCode);
        await signInPage.keyboard.press("Enter");
        await expect(signInPage).not.toHaveURL(/\/auth\/login/);
        expect(await hasSession(context)).toBe(true);
      } finally {
        await context.close();
      }
    });

    const [signInBackupCode, removalBackupCode] = backupCodes;
    // Signed in with a backup code; this session is the one turning 2FA off must sign out.
    const backupCodeSession = await browser.newContext();
    try {
      await test.step("signs in with a backup code", async () => {
        const signInPage = await backupCodeSession.newPage();
        await startSignIn(signInPage, email, name);
        await signInPage.getByRole("button", { name: "Use a backup code" }).click();
        await signInPage.getByLabel("Backup code").fill(signInBackupCode);
        await signInPage.getByRole("button", { name: "Submit" }).click();
        await expect(signInPage).not.toHaveURL(/\/auth\/login/);
        expect(await hasSession(backupCodeSession)).toBe(true);
      });

      await test.step("a backup code used to sign in can't turn 2FA off; an unused one can", async () => {
        await openProfile(page);
        const dialog = page.getByRole("dialog", { name: "Turn off two-factor authentication" });
        await openDialogFromSwitch(twoFactorSwitch, dialog);
        await dialog.getByLabel("Password", { exact: true }).fill(name);
        await dialog.getByRole("button", { name: "Use a backup code instead" }).click();

        const field = dialog.getByLabel("Backup code");
        await field.fill(signInBackupCode);
        await dialog.getByRole("button", { name: "Turn off" }).click();
        await expect(
          dialog.getByText("That backup code didn't work. Each backup code works only once.")
        ).toBeVisible();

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

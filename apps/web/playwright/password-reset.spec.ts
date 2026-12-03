import { type Page, expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { JOURNEY_PASSWORD, expectLoginRefused, logInThroughForm } from "./utils/auth-forms";
import { waitForEmailLink } from "./utils/mailbox";

/**
 * Both reset forms are server-rendered, and a submit that lands before hydration does nothing (hydration
 * also clears what was typed). So fill and submit again until the page moves on. A late second submit of
 * the reset form is harmless: the first one has already navigated, and the URL is what is checked.
 */
const submitUntilURL = async (page: Page, url: RegExp, fill: () => Promise<void>): Promise<void> => {
  await expect(async () => {
    if (!url.test(page.url())) {
      await fill();
      await page.getByRole("button", { name: "Reset password" }).click({ timeout: 3000 });
    }
    await expect(page).toHaveURL(url, { timeout: 5000 });
  }).toPass({ timeout: 30_000 });
};

/**
 * Forgot password, end to end: request a reset, open the emailed link, set a new password, and log in with
 * it through the form. The old password must stop working. Password reset is on in the E2E stack
 * (`PASSWORD_RESET_DISABLED=0`) and the link is read from the mail catcher, because the token is stored
 * hashed.
 */
test.describe("Password reset", () => {
  test("resets the password from the emailed link and only the new one logs in", async ({ page, users }) => {
    // The fixture's password is the user's name.
    const oldPassword = `Reset-${Date.now()}`;
    const email = `password-reset-${test.info().workerIndex}-${Date.now()}@example.com`;
    await users.create({ name: oldPassword, email, skipSurveySeed: true });

    const requestedAt = new Date();
    await test.step("request a reset", async () => {
      await page.goto("/auth/forgot-password");
      await submitUntilURL(page, /\/auth\/forgot-password\/email-sent/, async () => {
        await page.getByRole("textbox", { name: "Email" }).fill(email);
      });
    });

    await test.step("open the link and set a new password", async () => {
      const resetLink = await waitForEmailLink(email, /reset-password/, { since: requestedAt });
      await page.goto(resetLink);
      await page.waitForURL(/\/auth\/forgot-password\/reset\?/);
      await submitUntilURL(page, /\/auth\/forgot-password\/reset\/success/, async () => {
        await page.getByLabel("New password").fill(JOURNEY_PASSWORD);
        await page.getByLabel("Confirm password").fill(JOURNEY_PASSWORD);
      });
      await expect(page.getByRole("heading", { name: "Password reset successfully" })).toBeVisible();
    });

    await test.step("the old password no longer logs in", async () => {
      await expectLoginRefused(page, { email, password: oldPassword });
    });

    await test.step("the new password does", async () => {
      await logInThroughForm(page, { email, password: JOURNEY_PASSWORD });
    });
  });
});

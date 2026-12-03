import { expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { JOURNEY_PASSWORD, expectLoginRefused, logInThroughForm, uniqueEmail } from "./utils/auth-forms";
import { clickUntilURL } from "./utils/click-until";
import { waitForEmailLink } from "./utils/mailbox";

/**
 * Forgot password, end to end: request a reset, open the emailed link, set a new password, and log in with
 * it through the form. The old password must stop working. Password reset is on in the E2E stack
 * (`PASSWORD_RESET_DISABLED=0`) and the link is read from the mail catcher, because the token is stored
 * hashed.
 *
 * Both reset forms are server-rendered, and a submit that lands before hydration does nothing, so each is
 * filled and submitted until the page moves on. A second reset request only sends a second link, and the
 * newest is used.
 */
test.describe("Password reset", () => {
  test("resets the password from the emailed link and only the new one logs in", async ({ page, users }) => {
    // The fixture's password is the user's name.
    const oldPassword = `Reset-${Date.now()}`;
    const email = uniqueEmail("password-reset");
    await users.create({ name: oldPassword, email, skipSurveySeed: true });

    const requestedAt = new Date();
    await test.step("request a reset", async () => {
      await page.goto("/auth/forgot-password");
      await clickUntilURL(
        page.getByRole("button", { name: "Reset password" }),
        /\/auth\/forgot-password\/email-sent/,
        {
          beforeClick: () => page.getByRole("textbox", { name: "Email" }).fill(email),
        }
      );
    });

    await test.step("open the link and set a new password", async () => {
      const resetLink = await waitForEmailLink(email, /reset-password/, { since: requestedAt });
      await page.goto(resetLink);
      await page.waitForURL(/\/auth\/forgot-password\/reset\?/);
      await clickUntilURL(
        page.getByRole("button", { name: "Reset password" }),
        /\/auth\/forgot-password\/reset\/success/,
        {
          beforeClick: async () => {
            await page.getByLabel("New password").fill(JOURNEY_PASSWORD);
            await page.getByLabel("Confirm password").fill(JOURNEY_PASSWORD);
          },
        }
      );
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

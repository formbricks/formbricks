import { expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";

test.describe("Login form", () => {
  // ENG-7925. Opening the email form used to focus Email on a 100 ms timer. When a person, a password
  // manager or the shared `login()` helper reached Password first, the timer pulled focus back, the
  // password landed at the end of the email, and sign-in never got past the form. The page clock holds
  // that timer until the password is typed, so the race goes the bad way every time instead of
  // occasionally on a loaded CI runner. A component test can't prove this: happy-dom can't show that
  // focus stays put once a delay has passed (CODING_STANDARDS.md, Testing Guidelines).
  test("keeps what is typed in Password there", async ({ page }) => {
    const email = "focus-check@example.com";
    const password = "not-a-real-password";
    const emailField = page.getByPlaceholder("work@email.com");
    const passwordField = page.getByPlaceholder("*******");

    await page.clock.install();
    await page.goto("/auth/login");
    await page.waitForLoadState("load");
    await page.clock.pauseAt(Date.now() + 60_000);
    // Server-rendered: a click before hydration does nothing, so click until the fields show.
    await clickUntilVisible(page.getByRole("button", { name: "Log in with Email" }), emailField);

    await expect(emailField).toBeFocused();
    await emailField.fill(email);
    await passwordField.click();
    await page.keyboard.type(password);
    // Any focus the form still has queued runs now, before the person would press Enter.
    await page.clock.runFor(1_000);

    await expect(passwordField).toBeFocused();
    await expect(passwordField).toHaveValue(password);
    await expect(emailField).toHaveValue(email);
  });
});

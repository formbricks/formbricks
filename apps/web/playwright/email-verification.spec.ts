import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import {
  JOURNEY_PASSWORD,
  VERIFICATION_REQUESTED_URL,
  expectLoginRefused,
  submitSignupForm,
  uniqueEmail,
} from "./utils/auth-forms";
import { waitForEmailLink } from "./utils/mailbox";

/**
 * Email verification is on in the E2E stack (`EMAIL_VERIFICATION_DISABLED=0`, as on Cloud). A new account
 * cannot log in until its address is verified; opening the emailed link in the browser that signed up
 * verifies it and signs the person in (ENG-1746, bound to that browser by ENG-2562). first-run.spec.ts
 * covers the link opened in another browser, which verifies without signing in.
 */
test.describe("Email verification", () => {
  test("a new account cannot log in until the emailed link is opened", async ({ page }) => {
    const email = uniqueEmail("verify");

    await page.goto("/auth/signup");
    await submitSignupForm(page, { name: "Verify Person", email, password: JOURNEY_PASSWORD });
    await page.waitForURL(VERIFICATION_REQUESTED_URL);
    // The link is read before the refused login below, which sends a second, fresh link (`sendOnSignIn`).
    const verifyLink = await waitForEmailLink(email, /verify-email/);

    await test.step("the login form refuses the unverified account", async () => {
      await expectLoginRefused(page, { email, password: JOURNEY_PASSWORD });
      expect((await prisma.user.findUniqueOrThrow({ where: { email } })).emailVerified).toBe(false);
    });

    await test.step("opening the link verifies the address and signs the person in", async () => {
      await page.goto(verifyLink);
      await expect(page).not.toHaveURL(/\/auth\//, { timeout: 30_000 });
      expect((await prisma.user.findUniqueOrThrow({ where: { email } })).emailVerified).toBe(true);
      // Signed in: the session endpoint knows the user.
      const session = await page.request.get("/api/auth/get-session");
      expect((await session.json())?.user?.email).toBe(email);
    });
  });
});

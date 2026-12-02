import AxeBuilder from "@axe-core/playwright";
import { type Page, expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { MOCK_PASSWORD } from "./utils/mock";

const name = "SignUp Flow User";
const password = MOCK_PASSWORD;

/** A fresh address for every attempt, so a retry or a parallel worker never meets an existing account. */
const uniqueSignupEmail = (prefix: string): string => {
  const { workerIndex, retry } = test.info();
  return `${prefix}-${workerIndex}-${retry}-${Date.now()}@formbricks.com`;
};

// "Continue with Email" is server-rendered, so a click that lands before hydration does nothing and the
// form never opens. Click again until the name field shows; once it does, the button is the disabled
// submit, so it is never clicked a second time.
const openEmailSignup = (page: Page) =>
  clickUntilVisible(page.getByText("Continue with Email"), page.getByTestId("signup-name"));

test.describe("Email Signup Flow Test", async () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/auth/signup");
    await openEmailSignup(page);
  });

  test("Valid User", async ({ page }) => {
    // Typed mixed-case, stored and shown lower-case.
    const email = uniqueSignupEmail("signup");
    const mixedCaseEmail = email.replace("signup", "SignUp");
    const normalizedEmailPattern = new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

    await page.fill('input[name="name"]', name);
    await page.getByPlaceholder("Full Name").press("Tab");
    await page.fill('input[name="email"]', mixedCaseEmail);
    await page.getByPlaceholder("work@email.com").press("Tab");
    await page.fill('input[name="password"]', password);
    await page.press('input[name="password"]', "Enter");
    await page.waitForURL(/\/auth\/signup-without-verification-success.*/);
    await expect(page).toHaveURL(/\/auth\/signup-without-verification-success.*/);
    await expect(page).not.toHaveURL(/token=undefined/);
    await expect(page.getByText(normalizedEmailPattern)).toBeVisible();
  });
});

// ENG-2428. The signed-out screens used to be covered by NoMobileOverlay below 640px, so
// nothing here could run at a phone width. These two guard what removing it bought: the
// layout reflows to 320px (WCAG 1.4.10), and the form is operable and free of AA violations.
const MOBILE = { width: 375, height: 812 };

// The same WCAG AA set survey-accessibility.spec.ts gates on.
const WCAG_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

const horizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("Signed-out screens on a phone", () => {
  test("reflow to 320px without horizontal scrolling", async ({ page }) => {
    // Two widths, each with a reason: 320 is the WCAG 1.4.10 floor, and 430 is the repo's
    // own `xs` breakpoint — the only place the auth surface changes behaviour between them.
    for (const width of [320, 430]) {
      await page.setViewportSize({ width, height: 812 });

      for (const path of ["/auth/login", "/auth/forgot-password", "/auth/signup"]) {
        await page.goto(path);
        await page.waitForLoadState("load");
        expect(await horizontalOverflow(page), `${path} at ${width}px`).toBe(0);
      }

      // The email step is what actually fills the card — six SSO buttons, two fields and a
      // captcha only exist once it is expanded.
      await page.goto("/auth/login");
      await page.getByRole("button", { name: "Log in with Email" }).dispatchEvent("click");
      await expect(page.getByPlaceholder("work@email.com")).toBeVisible();
      expect(await horizontalOverflow(page), `expanded login at ${width}px`).toBe(0);
    }
  });

  test("the signup form is labelled and operable at 375px", async ({ page }) => {
    const mobileEmail = uniqueSignupEmail("signup-mobile");

    await page.setViewportSize(MOBILE);
    await page.goto("/auth/signup");
    await openEmailSignup(page);

    await page.getByTestId("signup-name").fill(name);
    await page.getByTestId("signup-email").fill(mobileEmail);
    await page.getByTestId("signup-password").fill(password);

    // axe's `label` rule (wcag2a) is what holds the labels to account — it fails on any
    // input without an accessible name, without pinning the copy to a string in this spec.

    const results = await new AxeBuilder({ page }).withTags(WCAG_AA_TAGS).analyze();
    const summary = results.violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ");
    expect(results.violations, `axe AA violations: ${summary}`).toEqual([]);

    await page.getByTestId("signup-submit").click();
    await page.waitForURL(/\/auth\/signup-without-verification-success.*/);
  });
});

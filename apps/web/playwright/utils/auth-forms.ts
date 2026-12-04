import { type Page, expect } from "@playwright/test";
import { test } from "../lib/fixtures";
import { clickUntilVisible } from "./click-until";

/**
 * The signed-out forms, driven the way a person uses them. Every other spec signs in through the API
 * (`fixtures/users.ts`), so these helpers are for the specs whose subject is the form itself.
 */

/**
 * A password the app accepts: 8+ characters with an uppercase letter and a digit. The breached-password
 * check is off in the E2E stack (`PASSWORD_HIBP_CHECK_DISABLED`), so no test calls the external service.
 */
export const JOURNEY_PASSWORD = "Journey-passw0rd-for-e2e";

/** A fresh address for every attempt, so a retry or a parallel worker never meets an existing account. */
export const uniqueEmail = (prefix: string): string => {
  const { workerIndex, retry } = test.info();
  return `${prefix}-${workerIndex}-${retry}-${Date.now()}@example.com`;
};

/** Email verification is on in the E2E stack, so sign-up always lands here. */
export const VERIFICATION_REQUESTED_URL = /\/auth\/verification-requested/;

/** Who signs up or logs in through the forms. */
export interface Credentials {
  email: string;
  password: string;
}

/**
 * Opens the email fields of the sign-up page already open. "Continue with Email" is server-rendered, so a
 * click that lands before hydration does nothing; it is clicked until the name field shows. Once it does,
 * the button is the disabled submit, so it is never clicked a second time.
 */
export const openEmailSignup = (page: Page): Promise<void> =>
  clickUntilVisible(page.getByText("Continue with Email"), page.getByTestId("signup-name"));

/**
 * Fills and submits the email sign-up form on the page already open (`/auth/signup`, with or without an
 * invite token).
 */
export const submitSignupForm = async (
  page: Page,
  { name, email, password }: Credentials & { name: string }
): Promise<void> => {
  await openEmailSignup(page);
  await page.getByTestId("signup-name").fill(name);
  await page.getByTestId("signup-email").fill(email);
  await page.getByTestId("signup-password").fill(password);
  await page.getByTestId("signup-submit").click();
};

/**
 * Fills and submits the login form at `/auth/login`. The same button opens the email fields and then
 * submits them, so it is clicked until the email field shows, then the form is submitted with Enter.
 */
const submitLoginForm = async (page: Page, { email, password }: Credentials): Promise<void> => {
  await page.goto("/auth/login");
  const emailInput = page.getByPlaceholder("work@email.com");
  await clickUntilVisible(page.getByRole("button", { name: "Log in with Email" }), emailInput);
  // Opening the fields focuses the email input 100 ms later, once per click that opened them, and React
  // replays a click that landed before hydration. A focus that lands mid-fill moves the password's text into
  // the email field, so fill both until both hold what was typed.
  const passwordInput = page.getByPlaceholder("*******");
  await expect(async () => {
    await emailInput.fill(email);
    await passwordInput.fill(password);
    await expect(emailInput).toHaveValue(email, { timeout: 500 });
    await expect(passwordInput).toHaveValue(password, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await passwordInput.press("Enter");
};

/** Logs in through the form and waits until the app has taken the user off the auth pages. */
export const logInThroughForm = async (page: Page, credentials: Credentials): Promise<void> => {
  await submitLoginForm(page, credentials);
  await expect(page).not.toHaveURL(/\/auth\//, { timeout: 30_000 });
};

/**
 * Submits the login form and expects it to be refused: the form stays on the login page and shows an error.
 * An unverified account gets the same answer as a wrong password (ENG-2099), so this cannot tell them apart.
 */
export const expectLoginRefused = async (page: Page, credentials: Credentials): Promise<void> => {
  const signIn = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/auth/sign-in/email"
  );
  await submitLoginForm(page, credentials);
  expect((await signIn).status()).toBe(401);
  // The auth pages use react-hot-toast's plain Toaster, whose toasts are `role="status"`.
  await expect(page.getByRole("status").filter({ hasText: "Invalid email or password" })).toBeVisible();
  await expect(page).toHaveURL(/\/auth\/login/);
};

import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import {
  JOURNEY_PASSWORD,
  VERIFICATION_REQUESTED_URL,
  logInThroughForm,
  submitSignupForm,
  uniqueEmail,
} from "./utils/auth-forms";
import { clickUntilVisible } from "./utils/click-until";
import { activateSurvey, createSurveyFromScratch } from "./utils/helper";
import { waitForEmailLink } from "./utils/mailbox";

/**
 * The start of the funnel, as one person walks it: sign up through the form, verify the address, log in
 * through the login form, create and publish the first survey from onboarding, then see a respondent's
 * answer in the summary. Every other spec seeds its user and signs in through the API, so this is the only
 * place the signup form, the login form and onboarding meet.
 *
 * Deterministic by environment: the E2E stack has no PostHog key, so every A/B flag
 * (`a-b_surveys_featured-templates-create-with-ai` and the others) evaluates to false, and it is not Cloud
 * (`IS_FORMBRICKS_CLOUD`), so onboarding has no plan step. The journey takes "Start from scratch", not
 * "Create with AI".
 */

const ONBOARDING_SURVEY_URL = /\/organizations\/[^/]+\/workspaces\/new\/survey/;
const DISTRIBUTIONS_URL = /\/workspaces\/[^/]+\/surveys\/([^/]+)\/distributions(\?.*)?$/;
// The single open text element "Start from scratch" creates (see `OPEN_TEXT_PRESET_HEADLINE` in seed.ts).
const FIRST_QUESTION = "What would you like to know?";

const answerAsRespondent = async (page: Page, surveyId: string, answer: string): Promise<void> => {
  await page.goto(`/s/${surveyId}`);
  await expect(page.getByText(FIRST_QUESTION)).toBeVisible();
  // The editor writes a typographic ellipsis ("Type your answer here…"); seeded surveys use three dots.
  await page.getByPlaceholder(/^Type your answer here/).fill(answer);
  await page.getByRole("button", { name: "Next" }).click();
};

test.describe("First run", () => {
  test("signs up, verifies, logs in, publishes the first survey and sees the first response", async ({
    page,
    browser,
  }) => {
    const name = "First Run Person";
    const email = uniqueEmail("first-run");
    const answer = `First answer ${Date.now()}`;

    await test.step("sign up through the form", async () => {
      // Typed mixed-case, stored and shown lower-case.
      await page.goto("/auth/signup");
      await submitSignupForm(page, {
        name,
        email: email.replace("first-run", "First-Run"),
        password: JOURNEY_PASSWORD,
      });
      await page.waitForURL(VERIFICATION_REQUESTED_URL);
      await expect(page).not.toHaveURL(/token=undefined/);
      await expect(page.getByText(email)).toBeVisible();
    });

    await test.step("open the verification link from the email in another browser", async () => {
      const verifyLink = await waitForEmailLink(email, /verify-email/);
      // The link is opened the way it often is, from a mail client on another device: without the
      // sign-up browser's cookies, so it verifies the address but signs nobody in (ENG-2562).
      await page.context().clearCookies();
      await page.goto(verifyLink);
      await page.waitForURL(/\/auth\/login/);
      await expect
        .poll(async () => (await prisma.user.findUnique({ where: { email } }))?.emailVerified)
        .toBe(true);
    });

    await test.step("the login form keeps what is typed in Password there", async () => {
      // ENG-7925. Email used to be focused on a 100 ms timer; whoever reached Password first, a fast
      // typist, a password manager or `login()`, had focus pulled back and the password appended to the
      // email. A page clock holds any such timer until Password has the text, so the race goes the bad
      // way on every run rather than only on a loaded runner. Its own context keeps the clock out of the
      // rest of the journey.
      const context = await browser.newContext();
      try {
        const loginPage = await context.newPage();
        const emailField = loginPage.getByPlaceholder("work@email.com");
        const passwordField = loginPage.getByPlaceholder("*******");
        await loginPage.clock.install();
        await loginPage.goto("/auth/login");
        await loginPage.waitForLoadState("load");
        await loginPage.clock.pauseAt(Date.now() + 60_000);
        await clickUntilVisible(loginPage.getByRole("button", { name: "Log in with email" }), emailField);

        await emailField.fill(email);
        await passwordField.click();
        await loginPage.keyboard.type(JOURNEY_PASSWORD);
        await loginPage.clock.runFor(1_000);

        await expect(passwordField).toBeFocused();
        await expect(passwordField).toHaveValue(JOURNEY_PASSWORD);
        await expect(emailField).toHaveValue(email);
      } finally {
        await context.close();
      }
    });

    await test.step("log in through the login form and land in onboarding", async () => {
      await logInThroughForm(page, { email, password: JOURNEY_PASSWORD });
      await page.waitForURL(ONBOARDING_SURVEY_URL);
    });

    const surveyId = await test.step("create the first survey from scratch and publish it", async () => {
      // `cx` is the onboarding editor: "Save & close" publishes and opens the survey's Distributions tab.
      await createSurveyFromScratch(page, { mode: "cx" });
      await activateSurvey(page, { via: "saveAndClose" });
      await page.waitForURL(DISTRIBUTIONS_URL);
      return DISTRIBUTIONS_URL.exec(new URL(page.url()).pathname)?.[1] ?? "";
    });
    expect(surveyId).not.toBe("");

    await test.step("a respondent answers the survey link", async () => {
      const respondentContext = await browser.newContext();
      try {
        await answerAsRespondent(await respondentContext.newPage(), surveyId, answer);
        // The survey sends the response in the background; closing the context first could abort it.
        await expect
          .poll(async () => prisma.response.count({ where: { surveyId, finished: true } }), {
            timeout: 20_000,
          })
          .toBe(1);
      } finally {
        await respondentContext.close();
      }
    });

    await test.step("the response shows in the summary", async () => {
      await page.goto(page.url().replace(/\/distributions(\?.*)?$/, "/summary"));
      await expect(page.getByText("1 response", { exact: true }).first()).toBeVisible();
      await expect(page.getByText(answer).first()).toBeVisible();
    });
  });
});

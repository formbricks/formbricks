import { createId } from "@paralleldrive/cuid2";
import { type Locator, type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { type UsersFixture } from "./fixtures/users";
import { test } from "./lib/fixtures";
import { createUserWithApiKey } from "./utils/api-key";
import { waitForAuthzedOutbox } from "./utils/authzed";
import { i18nValue } from "./utils/kitchen-sink";
import { SEEDED_ENDING_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";

/**
 * What a respondent meets on a public link survey (`/s/<id>`): the gates in front of it, a response left
 * halfway, values carried in on the URL, and a second language.
 *
 * Each decision behind these screens is unit-tested where it is made: `public-access.ts` (which states
 * serve and which take responses), `single-use-link.ts` (the link check), `pin-token.ts`, the v2 client
 * responses route (`utils.test.ts` refuses a response to a survey that is not in progress), the prefill
 * parsers and `hidden-fields.ts`, and the response pipeline's auto-complete. What only a browser shows is
 * that they are wired together: the server page picks the gate, the published survey bundle renders behind
 * it, and the response it posts is the one the database stores. So every test starts from a survey seeded
 * through Prisma, answers it as an anonymous respondent, and reads the result back out of the database.
 *
 * Not covered here: the verify-email gate, which needs the emailed link (the mail catcher arrives with
 * the first-run journey, ENG-7524); personal links (`/c/<token>`), which need contacts; quotas and spam
 * protection, which are licensed features with their own gates.
 */

const CARD_TIMEOUT = 15_000;
/** The first submit of a run waits on a cold ingest route; the ending only shows once it has answered. */
const SUBMIT_TIMEOUT = 60_000;
const DB_TIMEOUT = 20_000;

const PLACEHOLDER = "Type your answer here...";

const openText = (headline: string) => ({
  id: createId(),
  type: "openText",
  headline: i18nValue(headline),
  placeholder: i18nValue(PLACEHOLDER),
  required: false,
  inputType: "text",
  charLimit: { enabled: false },
});

type TOpenTextQuestion = ReturnType<typeof openText>;

const asLegacyQuestions = (questions: unknown[]): TLegacyQuestions =>
  questions as unknown as TLegacyQuestions;

/**
 * The current card's Next/Finish control. The stacked card layout keeps the peeking cards mounted, each
 * with its own nav button, and only the active one is focusable (`survey-page-title.spec.ts`).
 */
const advanceButton = (page: Page, name: string | RegExp = /^(Next|Finish)$/): Locator =>
  page.getByRole("button", { name }).and(page.locator('[tabindex="0"]'));

/** The answer box of the open text card headed `headline`. */
const answerBox = (page: Page, headline: string): Locator => page.getByRole("textbox", { name: headline });

const answer = async (page: Page, question: TOpenTextQuestion, value: string) => {
  const box = answerBox(page, question.headline.default);
  await expect(box).toBeVisible({ timeout: CARD_TIMEOUT });
  await box.fill(value);
  await advanceButton(page).click();
};

/** The response row is written after the browser's POST/PUT resolves, so poll rather than race it. */
const pollStoredResponse = <T>(surveyId: string, pick: (response: StoredResponse) => T, message: string) =>
  expect.poll(
    async () => {
      const response = await prisma.response.findFirst({
        where: { surveyId },
        orderBy: { createdAt: "desc" },
        select: { data: true, finished: true, language: true, singleUseId: true },
      });
      return response ? pick(response) : null;
    },
    { timeout: DB_TIMEOUT, message }
  );

type StoredResponse = {
  data: unknown;
  finished: boolean;
  language: string | null;
  singleUseId: string | null;
};

const responseData = (response: StoredResponse) => response.data as Record<string, unknown>;

const countResponses = (surveyId: string) => prisma.response.count({ where: { surveyId } });

/** A fresh tenant with no surveys, for a test that only needs somewhere to seed one. */
const createWorkspace = async (users: UsersFixture) => {
  const user = await users.create({ skipSurveySeed: true });
  if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
  return { user, workspaceId: user.workspaceId };
};

test.describe("Link survey gates", () => {
  test("a PIN-protected survey refuses a wrong PIN and opens, and takes a response, with the right one", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createWorkspace(users);
    const question = openText("What should we build next?");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: asLegacyQuestions([question]),
      data: { pin: "1234" },
    });

    await page.goto(`/s/${surveyId}`);
    await expect(page.getByText("This survey is protected. Enter the PIN below.")).toBeVisible({
      timeout: CARD_TIMEOUT,
    });
    // The survey is not in the page before the PIN is right: the server hands it over only then.
    await expect(answerBox(page, question.headline.default)).toHaveCount(0);

    const firstDigit = page.getByRole("textbox", { name: "Digit 1 of 4" });

    await test.step("a wrong PIN is refused", async () => {
      const verification = page.waitForResponse((response) =>
        response.url().includes("/api/internal/link-survey-pin-verifications")
      );
      await firstDigit.click();
      await page.keyboard.type("9999");
      expect((await verification).status()).toBeGreaterThanOrEqual(400);
      await expect(answerBox(page, question.headline.default)).toHaveCount(0);
      // The boxes clear and unlock again once the error has shown.
      await expect(firstDigit).toBeEnabled();
      await expect(firstDigit).toHaveValue("");
    });

    await test.step("the right PIN opens the survey, and its response is stored", async () => {
      await firstDigit.click();
      await page.keyboard.type("1234");
      await answer(page, question, "A PIN-protected answer");
      await expect(page.getByText(SEEDED_ENDING_HEADLINE)).toBeVisible({ timeout: SUBMIT_TIMEOUT });

      await pollStoredResponse(
        surveyId,
        (response) => ({ finished: response.finished, answer: responseData(response)[question.id] }),
        "The response given behind the PIN was not stored"
      ).toEqual({ finished: true, answer: "A PIN-protected answer" });
    });
  });

  test("a single-use link opens once, then shows the survey as answered", async ({ page, users }) => {
    // Minted through the management API, the way an operator gets them, so the link carries a real
    // signature rather than one this test re-implements.
    const { userId, workspaceId, apiKey } = await createUserWithApiKey(users);
    const question = openText("How did the onboarding call go?");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId,
      elements: asLegacyQuestions([question]),
      data: { singleUse: { enabled: true, isEncrypted: false } },
    });
    await waitForAuthzedOutbox([surveyId]);

    const minted = await page.request.get(`/api/v1/management/surveys/${surveyId}/singleUseIds?limit=1`, {
      headers: { "x-api-key": apiKey },
    });
    expect(minted.status(), await minted.text()).toBe(200);
    const [link] = ((await minted.json()) as { data: string[] }).data;
    const singleUseUrl = new URL(link);
    const suId = singleUseUrl.searchParams.get("suId");
    // Relative to baseURL, so the suite also runs against an app on another host or port.
    const singleUsePath = `${singleUseUrl.pathname}${singleUseUrl.search}`;

    await test.step("without a link, the survey is invitation-only", async () => {
      await page.goto(`/s/${surveyId}`);
      await expect(page.getByText("This survey can only be taken by invitation.")).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
      await expect(answerBox(page, question.headline.default)).toHaveCount(0);
    });

    await test.step("the first visit of the link takes a response bound to it", async () => {
      await page.goto(singleUsePath);
      await answer(page, question, "It went well");
      await expect(page.getByText(SEEDED_ENDING_HEADLINE)).toBeVisible({ timeout: SUBMIT_TIMEOUT });

      await pollStoredResponse(
        surveyId,
        (response) => ({ finished: response.finished, singleUseId: response.singleUseId }),
        "The single-use response was not stored against its link"
      ).toEqual({ finished: true, singleUseId: suId });
    });

    await test.step("the second visit shows the used state and no survey", async () => {
      await page.goto(singleUsePath);
      await expect(page.getByText("The survey has already been answered.")).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
      await expect(answerBox(page, question.headline.default)).toHaveCount(0);
      expect(await countResponses(surveyId)).toBe(1);
    });
  });

  test("a paused or scheduled survey shows its inactive screen and takes no response", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createWorkspace(users);
    const question = openText("Would you recommend us?");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: asLegacyQuestions([question]),
      status: "paused",
    });

    await test.step("paused", async () => {
      await page.goto(`/s/${surveyId}`);
      await expect(page.getByRole("heading", { name: "Survey Paused" })).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
      await expect(answerBox(page, question.headline.default)).toHaveCount(0);
    });

    await test.step("scheduled to open in the future", async () => {
      // A scheduled survey is a paused one with a publish date (`survey-renderer.tsx`).
      await prisma.survey.update({
        where: { id: surveyId },
        data: { publishOn: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) },
      });
      await page.goto(`/s/${surveyId}`);
      await expect(page.getByRole("heading", { name: "Survey scheduled." })).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
      await expect(page.getByText("This survey opens soon.")).toBeVisible();
      await expect(answerBox(page, question.headline.default)).toHaveCount(0);
    });

    await test.step("in progress, the same survey opens: the screens above came from its state", async () => {
      await prisma.survey.update({
        where: { id: surveyId },
        data: { status: "inProgress", publishOn: null },
      });
      await page.goto(`/s/${surveyId}`);
      await expect(answerBox(page, question.headline.default)).toBeVisible({ timeout: CARD_TIMEOUT });
    });

    // Neither inactive screen rendered the survey, so nothing could post a response.
    expect(await countResponses(surveyId)).toBe(0);
  });

  test("a survey closes once its response limit is reached", async ({ page, users }) => {
    const { user, workspaceId } = await createWorkspace(users);
    const question = openText("What is your role?");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: asLegacyQuestions([question]),
      data: { autoComplete: 1 },
    });

    await test.step("the first respondent gets the survey and completes it", async () => {
      await page.goto(`/s/${surveyId}`);
      await answer(page, question, "Product manager");
      await expect(page.getByText(SEEDED_ENDING_HEADLINE)).toBeVisible({ timeout: SUBMIT_TIMEOUT });
    });

    await test.step("the limit closes the survey", async () => {
      // The response pipeline job, run by the app's own BullMQ worker, counts finished responses and
      // closes the survey.
      await expect
        .poll(
          async () =>
            (await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: { status: true } }))
              .status,
          { timeout: DB_TIMEOUT, message: "The response limit did not close the survey" }
        )
        .toBe("completed");
    });

    await test.step("the next respondent gets the closed screen and cannot respond", async () => {
      await page.goto(`/s/${surveyId}`);
      await expect(page.getByRole("heading", { name: "Survey closed" })).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
      await expect(answerBox(page, question.headline.default)).toHaveCount(0);
      expect(await countResponses(surveyId)).toBe(1);
    });
  });
});

test.describe("Link survey responses", () => {
  test("a respondent who leaves after two of four cards leaves a partial response and a drop-off", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createWorkspace(users);
    const questions = [
      openText("What do you use us for?"),
      openText("What would you miss most?"),
      openText("What should we change?"),
      openText("Anything else?"),
    ];
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: asLegacyQuestions(questions),
    });

    await test.step("answer two cards and leave", async () => {
      await page.goto(`/s/${surveyId}`);
      await answer(page, questions[0], "Customer research");
      await answer(page, questions[1], "The summary page");
      await expect(answerBox(page, questions[2].headline.default)).toBeVisible({ timeout: CARD_TIMEOUT });

      // The second card's answer reaches the stored response through its own update, so the respondent
      // only leaves once it has.
      await pollStoredResponse(
        surveyId,
        (response) => ({ finished: response.finished, data: responseData(response) }),
        "The two answers were not stored as a partial response"
      ).toEqual({
        finished: false,
        data: { [questions[0].id]: "Customer research", [questions[1].id]: "The summary page" },
      });
      await page.goto("about:blank");
    });

    await test.step("the summary counts the drop-off on the last card answered", async () => {
      await user.login();
      await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/summary`);

      const dropOffs = page.getByTestId("dropOffs-toggle");
      await expect(dropOffs).toContainText("Drop-Offs");
      await expect(dropOffs).toContainText("1", { timeout: CARD_TIMEOUT });
      await dropOffs.click();

      // Drop-off is attributed to the last card the respondent interacted with (`getSurveySummaryDropOff`).
      await expect(page.getByTestId(`drop-off-row-${questions[1].id}`)).toContainText("100%");
      await expect(page.getByTestId(`drop-off-row-${questions[0].id}`)).toContainText("0%");
      await expect(page.getByTestId(`drop-off-row-${questions[2].id}`)).toContainText("0%");
    });
  });

  test("URL values reach the stored response: hidden fields, a shown prefill and a skipped one", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createWorkspace(users);
    const company = openText("Which company are you with?");
    const feedback = openText("What should we improve?");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: asLegacyQuestions([company, feedback]),
    });

    // A hidden field is an Embedded Data row linked to the survey; the legacy `hiddenFields` column is
    // only derived from these at load.
    const field = await prisma.embeddedData.create({
      data: { name: "ref", source: "ingested", dataType: "string", workspaceId, surveyId },
    });
    await prisma.surveyEmbeddedData.create({
      data: { storageKey: "ref", order: 0, surveyId, workspaceId, embeddedDataId: field.id },
    });

    const latestByRef = (ref: string) =>
      expect.poll(
        async () => {
          const responses = await prisma.response.findMany({
            where: { surveyId },
            select: { data: true, finished: true },
          });
          const match = responses.find(
            (response) => (response.data as Record<string, unknown>).ref === ref && response.finished
          );
          return match ? (match.data as Record<string, unknown>) : null;
        },
        { timeout: DB_TIMEOUT, message: `No finished response carries ref=${ref}` }
      );

    await test.step("a prefilled answer is shown on its card, and the hidden field is stored", async () => {
      await page.goto(`/s/${surveyId}?ref=newsletter-may&${company.id}=Acme`);
      await expect(answerBox(page, company.headline.default)).toHaveValue("Acme", { timeout: CARD_TIMEOUT });
      await advanceButton(page).click();
      await answer(page, feedback, "Faster exports");
      await expect(page.getByText(SEEDED_ENDING_HEADLINE)).toBeVisible({ timeout: SUBMIT_TIMEOUT });

      await latestByRef("newsletter-may").toEqual({
        ref: "newsletter-may",
        [company.id]: "Acme",
        [feedback.id]: "Faster exports",
      });
    });

    await test.step("with skipPrefilled, the prefilled card is skipped and its answer still stored", async () => {
      await page.goto(`/s/${surveyId}?ref=partner-portal&${company.id}=Globex&skipPrefilled=true`);
      await expect(answerBox(page, feedback.headline.default)).toBeVisible({ timeout: CARD_TIMEOUT });
      await expect(answerBox(page, company.headline.default)).toBeHidden();
      await answer(page, feedback, "More integrations");
      await expect(page.getByText(SEEDED_ENDING_HEADLINE)).toBeVisible({ timeout: SUBMIT_TIMEOUT });

      await latestByRef("partner-portal").toEqual({
        ref: "partner-portal",
        [company.id]: "Globex",
        [feedback.id]: "More integrations",
      });
    });
  });

  test("a two-language survey renders in the second language, switches, and records the language", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createWorkspace(users);
    const [english, german] = await Promise.all(
      ["en", "de"].map((code) =>
        prisma.language.create({ data: { code, workspaceId }, select: { id: true } })
      )
    );

    const t = (en: string, de: string) => ({ default: en, de });
    const plan = {
      id: createId(),
      type: "multipleChoiceSingle",
      headline: t("Which plan are you on?", "Welchen Tarif nutzen Sie?"),
      subheader: t("Pick the one on your invoice.", "Wählen Sie den Tarif auf Ihrer Rechnung."),
      required: true,
      buttonLabel: t("Next", "Weiter"),
      choices: [
        { id: createId(), label: t("Monthly", "Monatlich") },
        { id: createId(), label: t("Yearly", "Jährlich") },
      ],
    };
    const reason = {
      ...openText("Why that plan?"),
      headline: t("Why that plan?", "Warum dieser Tarif?"),
      placeholder: t(PLACEHOLDER, "Ihre Antwort..."),
      buttonLabel: t("Finish", "Absenden"),
    };
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: asLegacyQuestions([plan, reason]),
      endings: [{ id: createId(), type: "endScreen", headline: t("Thanks!", "Danke!") }],
      data: {
        showLanguageSwitch: true,
        languages: {
          create: [
            { languageId: english.id, default: true, enabled: true },
            { languageId: german.id, default: false, enabled: true },
          ],
        },
      },
    });

    const germanCard = async () => {
      await expect(page.getByText(plan.headline.de)).toBeVisible({ timeout: CARD_TIMEOUT });
      await expect(page.getByText(plan.subheader.de)).toBeVisible();
      await expect(page.getByRole("radio", { name: "Monatlich" })).toBeAttached();
      await expect(page.getByRole("radio", { name: "Jährlich" })).toBeAttached();
      await expect(advanceButton(page, "Weiter")).toBeVisible();
      await expect(page.getByText(plan.headline.default)).toHaveCount(0);
    };
    const switchTo = async (current: RegExp, target: string) => {
      await page.getByRole("button", { name: current }).click();
      await page.getByRole("button", { name: target, exact: true }).click();
    };

    await test.step("?lang=de renders the whole card in German", async () => {
      await page.goto(`/s/${surveyId}?lang=de`);
      await germanCard();
    });

    await test.step("the language switch moves the card to English and back", async () => {
      await switchTo(/Deutsch/, "English");
      await expect(page.getByText(plan.headline.default)).toBeVisible();
      await expect(page.getByText(plan.subheader.default)).toBeVisible();
      await expect(advanceButton(page, "Next")).toBeVisible();
      await expect(page.getByText(plan.headline.de)).toHaveCount(0);

      await switchTo(/English/, "Deutsch");
      await germanCard();
    });

    await test.step("the response is stored in German", async () => {
      await page
        .locator("label")
        .filter({ has: page.getByRole("radio", { name: "Jährlich" }) })
        .click();
      await advanceButton(page, "Weiter").click();
      const reasonBox = page.getByRole("textbox", { name: reason.headline.de });
      await expect(reasonBox).toBeVisible({ timeout: CARD_TIMEOUT });
      await reasonBox.fill("Günstiger");
      await advanceButton(page, "Absenden").click();
      await expect(page.getByText("Danke!")).toBeVisible({ timeout: SUBMIT_TIMEOUT });

      await pollStoredResponse(
        surveyId,
        (response) => ({
          finished: response.finished,
          language: response.language,
          plan: responseData(response)[plan.id],
          reason: responseData(response)[reason.id],
        }),
        "The German response was not stored with its language"
        // The response stores the canonical BCP-47 form of the survey language (`normalizeResponseLanguage`,
        // ENG-1067), so the survey's `de` is recorded as `de-DE`.
      ).toEqual({ finished: true, language: "de-DE", plan: "Jährlich", reason: "Günstiger" });
    });
  });
});

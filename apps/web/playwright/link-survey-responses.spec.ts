import { createId } from "@paralleldrive/cuid2";
import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import {
  CARD_TIMEOUT,
  OPEN_TEXT_PLACEHOLDER,
  advanceButton,
  answer,
  answerBox,
  createSurveyOwner,
  expectEndingCard,
  openTextQuestion,
  pollStoredResponse,
  pollStoredResponses,
} from "./utils/link-survey";
import {
  SEEDED_ENDING_HEADLINE,
  type TLegacyQuestions,
  seedHiddenField,
  seedPublishedSurvey,
} from "./utils/seed";

/**
 * What a respondent's answers become on a public link survey (`/s/<id>`): a response left halfway, values
 * carried in on the URL, and a response given in a second language. The parsing and matching behind each one
 * are unit-tested (`prefill/*.test.ts`, `hidden-fields.test.ts`, `survey-language-match`, `surveySummary`);
 * these tests check the published survey bundle and the real responses API together, so each one answers a
 * seeded survey and reads the stored response back out of the database.
 */

test.describe("Link survey responses", () => {
  test("a respondent who leaves after two of four cards leaves a partial response and a drop-off", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    const questions = [
      openTextQuestion("What do you use us for?"),
      openTextQuestion("What would you miss most?"),
      openTextQuestion("What should we change?"),
      openTextQuestion("Anything else?"),
    ];
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: questions as unknown as TLegacyQuestions,
    });

    await test.step("answer two cards and leave", async () => {
      await page.goto(`/s/${surveyId}`);
      await answer(page, questions[0], "Customer research");
      await answer(page, questions[1], "The summary page");
      await expect(answerBox(page, questions[2])).toBeVisible({ timeout: CARD_TIMEOUT });

      // The second card's answer reaches the stored response through its own update, so the respondent
      // only leaves once it has.
      await pollStoredResponse(
        surveyId,
        (response) => ({ finished: response.finished, data: response.data }),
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

      // The one drop-off is attributed to the last card the respondent interacted with
      // (`getSurveySummaryDropOff`), so that card's row carries all of it.
      await expect(page.getByTestId(`drop-off-row-${questions[1].id}`)).toContainText("100%");
    });
  });

  test("URL values reach the stored response: hidden fields, a shown prefill and a skipped one", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    const company = openTextQuestion("Which company are you with?");
    const feedback = openTextQuestion("What should we improve?");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: [company, feedback] as unknown as TLegacyQuestions,
    });
    await seedHiddenField({ workspaceId, surveyId, name: "ref" });

    /** The finished response that carries `ref`, so the two respondents below are told apart. */
    const pollFinishedByRef = (ref: string) =>
      pollStoredResponses(
        surveyId,
        (responses) =>
          responses.find((response) => response.finished && response.data.ref === ref)?.data ?? null,
        `No finished response carries ref=${ref}`
      );

    await test.step("a prefilled answer is shown on its card, and the hidden field is stored", async () => {
      await page.goto(`/s/${surveyId}?ref=newsletter-may&${company.id}=Acme`);
      await expect(answerBox(page, company)).toHaveValue("Acme", { timeout: CARD_TIMEOUT });
      await advanceButton(page).click();
      await answer(page, feedback, "Faster exports");
      await expectEndingCard(page, SEEDED_ENDING_HEADLINE);

      await pollFinishedByRef("newsletter-may").toEqual({
        ref: "newsletter-may",
        [company.id]: "Acme",
        [feedback.id]: "Faster exports",
      });
    });

    await test.step("with skipPrefilled, the prefilled card is skipped and its answer still stored", async () => {
      await page.goto(`/s/${surveyId}?ref=partner-portal&${company.id}=Globex&skipPrefilled=true`);
      await expect(answerBox(page, feedback)).toBeVisible({ timeout: CARD_TIMEOUT });
      await expect(answerBox(page, company)).toBeHidden();
      await answer(page, feedback, "More integrations");
      await expectEndingCard(page, SEEDED_ENDING_HEADLINE);

      await pollFinishedByRef("partner-portal").toEqual({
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
    const { user, workspaceId } = await createSurveyOwner(users);
    const [english, german] = await Promise.all(
      ["en", "de"].map((code) =>
        prisma.language.create({ data: { code, workspaceId }, select: { id: true } })
      )
    );

    /** A survey string in the default language (English) and in German. */
    const englishAndGerman = (en: string, de: string) => ({ default: en, de });
    const plan = {
      id: createId(),
      type: "multipleChoiceSingle",
      headline: englishAndGerman("Which plan are you on?", "Welchen Tarif nutzen Sie?"),
      subheader: englishAndGerman(
        "Pick the one on your invoice.",
        "Wählen Sie den Tarif auf Ihrer Rechnung."
      ),
      required: true,
      buttonLabel: englishAndGerman("Next", "Weiter"),
      choices: [
        { id: createId(), label: englishAndGerman("Monthly", "Monatlich") },
        { id: createId(), label: englishAndGerman("Yearly", "Jährlich") },
      ],
    };
    const reason = {
      ...openTextQuestion("Why that plan?"),
      headline: englishAndGerman("Why that plan?", "Warum dieser Tarif?"),
      placeholder: englishAndGerman(OPEN_TEXT_PLACEHOLDER, "Ihre Antwort..."),
      buttonLabel: englishAndGerman("Finish", "Absenden"),
    };
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: [plan, reason] as unknown as TLegacyQuestions,
      endings: [{ id: createId(), type: "endScreen", headline: englishAndGerman("Thanks!", "Danke!") }],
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

    const expectGermanCard = async () => {
      await expect(page.getByText(plan.headline.de)).toBeVisible({ timeout: CARD_TIMEOUT });
      await expect(page.getByText(plan.subheader.de)).toBeVisible();
      await expect(page.getByRole("radio", { name: "Monatlich" })).toBeAttached();
      await expect(page.getByRole("radio", { name: "Jährlich" })).toBeAttached();
      await expect(advanceButton(page, "Weiter")).toBeVisible();
      await expect(page.getByText(plan.headline.default)).toHaveCount(0);
    };
    const switchLanguage = async (current: RegExp, target: string) => {
      await page.getByRole("button", { name: current }).click({ timeout: CARD_TIMEOUT });
      await page.getByRole("button", { name: target, exact: true }).click();
    };

    await test.step("?lang=de renders the whole card in German", async () => {
      await page.goto(`/s/${surveyId}?lang=de`);
      await expectGermanCard();
    });

    await test.step("the language switch moves the card to English and back", async () => {
      await switchLanguage(/Deutsch/, "English");
      await expect(page.getByText(plan.headline.default)).toBeVisible();
      await expect(page.getByText(plan.subheader.default)).toBeVisible();
      await expect(advanceButton(page, "Next")).toBeVisible();
      await expect(page.getByText(plan.headline.de)).toHaveCount(0);

      await switchLanguage(/English/, "Deutsch");
      await expectGermanCard();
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
      await expectEndingCard(page, "Danke!");

      await pollStoredResponse(
        surveyId,
        (response) => ({
          finished: response.finished,
          language: response.language,
          plan: response.data[plan.id],
          reason: response.data[reason.id],
        }),
        "The German response was not stored with its language"
        // The response stores the canonical BCP-47 form of the survey language (`normalizeResponseLanguage`,
        // ENG-1067), so the survey's `de` is recorded as `de-DE`.
      ).toEqual({ finished: true, language: "de-DE", plan: "Jährlich", reason: "Günstiger" });
    });
  });
});

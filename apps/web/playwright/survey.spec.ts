import { createId } from "@paralleldrive/cuid2";
import { type Browser, type Locator, type Page, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@formbricks/database";
import { PHOTO_MAX_LONG_EDGE } from "@formbricks/types/storage";
import { type TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { type TSurveyEnding } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { surveys } from "@/playwright/utils/mock";
import { test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import { clickUntilVisible } from "./utils/click-until";
import { type CapturedStorageUpload } from "./utils/file-uploads";
import * as helper from "./utils/helper";
import { createSurvey, createSurveyFromScratch, createSurveyWithLogic } from "./utils/helper";
import { buildKitchenSinkQuestions, i18nValue } from "./utils/kitchen-sink";
import {
  CARD_TIMEOUT,
  advanceButton,
  createSurveyOwner,
  expectEndingCard,
  pollStoredResponse,
} from "./utils/link-survey";
import {
  type SdkHostPage,
  collectCspViolations,
  configuredAppUrl,
  serveSdkHostPage,
} from "./utils/sdk-host-page";
import {
  SEEDED_ENDING_HEADLINE,
  type TLegacyQuestions,
  seedPublishedSurvey,
  seedResponse,
} from "./utils/seed";
import { LOGIC_SURVEY, seedLogicSurvey } from "./utils/survey-logic-seed";

// Uploads in the editor and on the survey link are answered by this mock, so no test here needs the
// workspace's real file storage.
test.beforeEach(async ({ page }) => {
  await helper.mockStorageUploads(page);
});

const requireWorkspaceId = (user: { workspaceId?: string | null }): string => {
  if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
  return user.workspaceId;
};

/** A stored rich-text value without its markup, as the respondent reads it. */
const plain = (value: unknown): string => (typeof value === "string" ? getTextContent(value) : "");

type TStoredI18n = Record<string, string>;
type TStoredElement = Record<string, unknown> & { id: string; type: string; headline: TStoredI18n };
type TStoredBlock = {
  id: string;
  name: string;
  elements: TStoredElement[];
  logic?: TStoredLogic[];
  buttonLabel?: TStoredI18n;
};
type TStoredLogic = { conditions: TStoredGroup; actions: Record<string, unknown>[] };
type TStoredCondition = {
  operator: string;
  leftOperand: { type: string; value: string };
  rightOperand?: { type: string; value: string | number | string[] };
};
type TStoredGroup = { connector: string; conditions: (TStoredCondition | TStoredGroup)[] };

/** The browser's local day as the survey stores a date answer or condition: `YYYY-MM-DD`. */
const localIsoDate = (date: Date): string =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");

const labelsOf = (items: unknown): string[] =>
  (items as { label: TStoredI18n }[]).map((item) => plain(item.label.default));

// The matrix radio input is visually hidden (sr-only), so it never becomes actionable itself;
// its wrapping <label> is the visible control. Click the label, then assert the radio state.
const checkMatrixRadio = async (page: Page, name: string) => {
  const radio = page.getByRole("radio", { name });
  await radio.locator("..").click();
  await expect(radio).toBeChecked();
};

test.describe("Survey authoring", () => {
  test("saves the welcome card, elements and German translation built in the editor", async ({
    page,
    users,
  }) => {
    const user = await users.create();
    await user.login();
    const workspaceId = requireWorkspaceId(user);
    const params = surveys.createAndSubmit;
    const german = surveys.germanCreate;
    let surveyId = "";

    await test.step("add English and German to the workspace", async () => {
      await page.goto(`/workspaces/${workspaceId}/settings/workspace/languages`);
      for (const [search, name, match] of [
        ["Eng", "English", 0],
        ["German", "German", 1],
      ] as const) {
        // The page paints "Edit languages" before it hydrates, and a first click that lands earlier is dropped.
        const addLanguage = page.getByRole("button", { name: "Add language" });
        await clickUntilVisible(page.getByRole("button", { name: "Edit languages" }), addLanguage);
        await addLanguage.click();
        await page.getByRole("button", { name: "Select" }).click();
        await page.getByRole("textbox", { name: "Search items" }).fill(search);
        await page.getByText(name, { exact: true }).nth(match).click();
        await page.getByRole("button", { name: "Save changes" }).click();
        // The form leaves edit mode only once the save is stored.
        await expect(page.getByRole("button", { name: "Edit languages" })).toBeVisible();
      }
    });

    await test.step("build the survey", async () => {
      await gotoSurveyList(page, workspaceId);
      surveyId = await createSurvey(page, params);
    });

    await test.step("turn on translations and translate it into German", async () => {
      await page.getByText("Language").click();
      const translationsToggle = page.locator("#activate-translations-toggle");
      await expect(translationsToggle).toBeVisible();
      if ((await translationsToggle.getAttribute("aria-checked")) !== "true") {
        await translationsToggle.click();
        await expect(translationsToggle).toHaveAttribute("aria-checked", "true");
      }
      // A survey without a default language asks for one first.
      const defaultLanguageSelect = page.locator("button", { hasText: "Select language" });
      if (await defaultLanguageSelect.isVisible()) {
        await defaultLanguageSelect.click();
        await page.getByText("English (en)", { exact: true }).click();
        await page.getByRole("button", { name: "Set default language" }).click();
      }
      await page
        .getByRole("row", { name: /German/ })
        .getByRole("switch")
        .click();

      await page.getByRole("cell", { name: "German" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await helper.fillModalRichTranslation(page, "welcomeCard.headline", german.welcomeCard.headline);
      await helper.fillModalTranslation(page, "welcomeCard.buttonLabel", german.welcomeCard.buttonLabel);
      await helper.fillModalRichTranslation(
        page,
        "blocks.0.elements.0.headline",
        german.openTextQuestion.question
      );
      await helper.fillModalTranslation(
        page,
        "blocks.0.elements.0.placeholder",
        german.openTextQuestion.placeholder
      );
      await helper.fillModalTranslation(page, "blocks.0.buttonLabel", german.next);
      await helper.fillModalRichTranslation(
        page,
        "blocks.1.elements.0.headline",
        german.singleSelectQuestion.question
      );
      await helper.fillModalTranslation(page, "blocks.3.elements.0.rows.0.label", german.matrix.rows[0]);
      // A survey publishes only with every text translated: give the rest a German placeholder.
      for (const row of await page.locator('[data-testid^="translation-row-"]').all()) {
        const path = (await row.getAttribute("data-testid"))!.replace("translation-row-", "");
        const editor = row.locator(".editor-input");
        if ((await editor.count()) > 0) {
          if (!(await editor.first().innerText()).trim()) {
            await helper.fillModalRichTranslation(page, path, `DE ${path}`);
          }
        } else if (!(await row.locator("input").inputValue())) {
          await helper.fillModalTranslation(page, path, `DE ${path}`);
        }
      }
      await page.getByRole("button", { name: "Save" }).click();
    });

    await test.step("publish it as a link survey and share its German link", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.locator("#howToSendCardTrigger").click();
      await page.locator("#howToSendCardOption-link").click();
      await helper.publishSurvey(page);

      await page.getByLabel("Select language").click();
      await page.getByText("German").click();
      await page.getByLabel("Copy survey link to clipboard").click();
      const germanSurveyUrl = new URL((await page.evaluate("navigator.clipboard.readText()")) as string);
      expect(germanSurveyUrl.pathname).toBe(`/s/${surveyId}`);
      expect(germanSurveyUrl.searchParams.get("lang")).toMatch(/^de/);
    });

    await test.step("the saved survey has what was built", async () => {
      const saved = await prisma.survey.findUniqueOrThrow({
        where: { id: surveyId },
        select: {
          type: true,
          status: true,
          welcomeCard: true,
          blocks: true,
          languages: { select: { default: true, enabled: true, language: { select: { code: true } } } },
        },
      });
      expect(saved.type).toBe("link");
      expect(saved.status).toBe("inProgress");

      const languages = saved.languages.map(({ language, ...rest }) => ({ code: language.code, ...rest }));
      expect(languages).toEqual(
        expect.arrayContaining([
          { code: expect.stringMatching(/^en/), default: true, enabled: true },
          { code: expect.stringMatching(/^de/), default: false, enabled: true },
        ])
      );
      const de = languages.find((language) => language.code.startsWith("de"))!.code;

      const welcomeCard = saved.welcomeCard as {
        enabled: boolean;
        headline: TStoredI18n;
        subheader: TStoredI18n;
        buttonLabel: TStoredI18n;
      };
      expect(welcomeCard.enabled).toBe(true);
      expect(plain(welcomeCard.headline.default)).toBe(params.welcomeCard.headline);
      expect(plain(welcomeCard.headline[de])).toBe(german.welcomeCard.headline);
      expect(plain(welcomeCard.subheader.default)).toBe(params.welcomeCard.description);
      expect(welcomeCard.buttonLabel[de]).toBe(german.welcomeCard.buttonLabel);

      const blocks = saved.blocks as unknown as TStoredBlock[];
      const [openText, singleSelect, pictureSelection, matrix, ranking] = blocks.map(
        (block) => block.elements[0]
      );
      expect(blocks.map((block) => block.elements.map((element) => element.type))).toEqual([
        [TSurveyElementTypeEnum.OpenText],
        [TSurveyElementTypeEnum.MultipleChoiceSingle],
        [TSurveyElementTypeEnum.PictureSelection],
        [TSurveyElementTypeEnum.Matrix],
        [TSurveyElementTypeEnum.Ranking],
      ]);

      expect(plain(openText.headline.default)).toBe(params.openTextQuestion.question);
      expect(plain(openText.headline[de])).toBe(german.openTextQuestion.question);
      expect(plain((openText.subheader as TStoredI18n).default)).toBe(params.openTextQuestion.description);
      expect(openText.placeholder).toEqual({
        default: params.openTextQuestion.placeholder,
        [de]: german.openTextQuestion.placeholder,
      });
      expect(blocks[0].buttonLabel?.[de]).toBe(german.next);

      expect(plain(singleSelect.headline.default)).toBe(params.singleSelectQuestion.question);
      expect(plain(singleSelect.headline[de])).toBe(german.singleSelectQuestion.question);
      expect(plain((singleSelect.subheader as TStoredI18n).default)).toBe(
        params.singleSelectQuestion.description
      );
      expect(labelsOf(singleSelect.choices)).toEqual([...params.singleSelectQuestion.options, "Other"]);
      expect((singleSelect.choices as { id: string }[]).at(-1)?.id).toBe("other");

      expect(plain(pictureSelection.headline.default)).toBe(params.pictureSelectQuestion.question);
      const pictures = pictureSelection.choices as { imageUrl: string; imageAltText?: TStoredI18n }[];
      expect(pictures).toHaveLength(2);
      expect(pictures.every((picture) => picture.imageUrl.length > 0)).toBe(true);
      expect(pictures[0].imageAltText?.default).toBe(params.pictureSelectQuestion.firstChoiceAltText);

      expect(plain(matrix.headline.default)).toBe(params.matrix.question);
      expect(labelsOf(matrix.rows)).toEqual(params.matrix.rows);
      expect(labelsOf(matrix.columns)).toEqual(params.matrix.columns);
      expect(plain((matrix.rows as { label: TStoredI18n }[])[0].label[de])).toBe(german.matrix.rows[0]);

      expect(plain(ranking.headline.default)).toBe(params.ranking.question);
      expect(labelsOf(ranking.choices)).toEqual([...params.ranking.choices, "Other"]);
      expect((ranking.choices as { id: string }[]).at(-1)?.id).toBe("other");
    });
  });
});

/**
 * The kitchen-sink survey (one element of every renderable type), plus the types it leaves out that a
 * respondent can still answer — NPS, consent, address and contact info — and an "Other" option on its
 * ranking, which asks for the respondent's own text.
 */
const KITCHEN_SINK_EXTRAS = {
  nps: "How likely are you to recommend us?",
  consent: "Do you accept the terms?",
  consentLabel: "I accept the terms",
  address: "Where do you live?",
  contactInfo: "How can we reach you?",
};

const buildRespondentQuestions = (baseURL: string) => {
  const kitchenSink = buildKitchenSinkQuestions(baseURL) as Record<string, unknown>[];
  const ranking = kitchenSink.find((question) => question.type === "ranking")!;
  ranking.choices = [...(ranking.choices as unknown[]), { id: "other", label: i18nValue("Other") }];
  const field = (placeholder: string, show = true, required = false) => ({
    show,
    required,
    placeholder: i18nValue(placeholder),
  });
  return [
    ...kitchenSink,
    {
      id: createId(),
      type: "nps",
      headline: i18nValue(KITCHEN_SINK_EXTRAS.nps),
      required: true,
      lowerLabel: i18nValue("Not likely"),
      upperLabel: i18nValue("Very likely"),
    },
    {
      id: createId(),
      type: "consent",
      headline: i18nValue(KITCHEN_SINK_EXTRAS.consent),
      label: i18nValue(KITCHEN_SINK_EXTRAS.consentLabel),
      required: true,
    },
    {
      id: createId(),
      type: "address",
      headline: i18nValue(KITCHEN_SINK_EXTRAS.address),
      required: true,
      addressLine1: field("Address Line 1", true, true),
      addressLine2: field("Address Line 2", false),
      city: field("City", true, true),
      state: field("State", false),
      zip: field("Zip", true, true),
      country: field("Country", false),
    },
    {
      id: createId(),
      type: "contactInfo",
      headline: i18nValue(KITCHEN_SINK_EXTRAS.contactInfo),
      required: true,
      firstName: field("First Name", true, true),
      lastName: field("Last Name", false),
      email: field("Email", false),
      phone: field("Phone", false),
      company: field("Company", false),
    },
  ] as Record<string, unknown>[];
};

const KITCHEN_SINK_WELCOME = {
  headline: "Welcome to the kitchen sink",
  description: "Every kind of question.",
};

test.describe("Answering a survey", () => {
  test("stores an answer to every element type and summarizes it", async ({ page, users, baseURL }) => {
    const user = await users.create({ skipSurveySeed: true });
    const workspaceId = requireWorkspaceId(user);
    const questions = buildRespondentQuestions(baseURL!);
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      name: "Kitchen sink",
      elements: questions as unknown as TLegacyQuestions,
      data: {
        welcomeCard: {
          enabled: true,
          headline: i18nValue(KITCHEN_SINK_WELCOME.headline),
          subheader: i18nValue(KITCHEN_SINK_WELCOME.description),
          timeToFinish: false,
          showResponseCount: false,
        },
      },
    });
    const idOf = (type: string) => questions.find((question) => question.type === type)!.id as string;
    const headlineOf = (type: string) =>
      (questions.find((question) => question.type === type)!.headline as { default: string }).default;
    const pictureChoiceIds = (
      questions.find((question) => question.type === "pictureSelection")!.choices as { id: string }[]
    ).map((choice) => choice.id);

    let cardIndex = 0;
    /** The card on screen, after checking it is the one expected, and a way to leave it. */
    const nextCard = async (type: string) => {
      const card = page.locator(`#questionCard-${cardIndex++}`);
      await expect(card.getByText(headlineOf(type), { exact: true })).toBeVisible();
      return card;
    };
    const submit = (card: Locator, name = "Next") => card.getByRole("button", { name, exact: true }).click();

    await test.step("answer every card", async () => {
      await page.goto(`/s/${surveyId}`);
      const welcome = page.locator("#questionCard--1");
      await expect(welcome.getByText(KITCHEN_SINK_WELCOME.headline)).toBeVisible();
      await expect(welcome.getByText(KITCHEN_SINK_WELCOME.description)).toBeVisible();
      await submit(welcome);

      let card = await nextCard("openText");
      await card.getByRole("textbox").fill("Open text answer");
      await submit(card);

      card = await nextCard("multipleChoiceSingle");
      await card.locator("label").filter({ hasText: "Pro" }).click();
      await submit(card);

      card = await nextCard("multipleChoiceMulti");
      await card.locator("label").filter({ hasText: "Surveys" }).click();
      await card.locator("label").filter({ hasText: "Integrations" }).click();
      await submit(card);

      card = await nextCard("rating");
      // The label, not the radio: the star's SVG would intercept a click on the input.
      await card.locator('label:has(input[value="4"])').click();
      await submit(card);

      card = await nextCard("ranking");
      for (const choice of ["Support", "Speed"]) await card.getByText(choice, { exact: true }).click();
      // Ranking "Other" opens a required free-text box inside it.
      await card.getByRole("button", { name: "Add Other to ranking" }).click();
      const rankingOther = card.getByRole("textbox", { name: "Other" });
      await submit(card);
      await expect(rankingOther).toHaveAttribute("aria-invalid", "true");
      await rankingOther.fill("Price");
      await submit(card);

      card = await nextCard("matrix");
      await checkMatrixRadio(page, "The product is easy to use Agree");
      await checkMatrixRadio(page, "Support is responsive Neutral");
      await submit(card);

      card = await nextCard("date");
      await card.getByRole("button", { name: /^Today,/ }).click();
      await submit(card);

      card = await nextCard("fileUpload");
      await card.locator("input[type=file]").setInputFiles({
        name: "file.doc",
        mimeType: "application/msword",
        buffer: Buffer.from("this is test"),
      });
      await expect(card.getByRole("button", { name: "Delete file.doc" })).toBeVisible();
      await submit(card);

      card = await nextCard("pictureSelection");
      // Picture choices are named by position, never by file name (a file name can carry personal data).
      await card.getByRole("img", { name: "Option 2" }).click();
      await submit(card);

      card = await nextCard("cta");
      await submit(card);

      card = await nextCard("nps");
      await card.getByText("8", { exact: true }).click();
      await submit(card);

      card = await nextCard("consent");
      await card.getByLabel(KITCHEN_SINK_EXTRAS.consentLabel).check();
      await submit(card);

      card = await nextCard("address");
      await card.getByLabel("Address Line 1").fill("Main Street 1");
      await card.getByLabel("City").fill("Berlin");
      await card.getByLabel("Zip").fill("10115");
      await submit(card);

      card = await nextCard("contactInfo");
      await card.getByLabel("First Name").fill("Jane");
      await submit(card, "Finish");

      await expect(page.getByText(SEEDED_ENDING_HEADLINE, { exact: true })).toBeVisible();
    });

    await test.step("the response stores every answer", async () => {
      await expect
        .poll(async () => {
          const response = await prisma.response.findFirst({
            where: { surveyId },
            select: { data: true, finished: true },
          });
          return response;
        })
        .toEqual({
          finished: true,
          data: expect.objectContaining({
            [idOf("openText")]: "Open text answer",
            [idOf("multipleChoiceSingle")]: "Pro",
            [idOf("multipleChoiceMulti")]: ["Surveys", "Integrations"],
            [idOf("rating")]: 4,
            [idOf("ranking")]: ["Support", "Speed", "Price"],
            [idOf("matrix")]: { "The product is easy to use": "Agree", "Support is responsive": "Neutral" },
            [idOf("date")]: localIsoDate(new Date()),
            [idOf("fileUpload")]: [expect.stringContaining("file.doc")],
            [idOf("pictureSelection")]: [pictureChoiceIds[1]],
            [idOf("nps")]: 8,
            [idOf("consent")]: "accepted",
            [idOf("address")]: ["Main Street 1", "", "Berlin", "", "10115", ""],
            [idOf("contactInfo")]: ["Jane", "", "", "", ""],
          }),
        });
    });

    await test.step("the summary counts the response and shows its answers", async () => {
      await user.login();
      await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/summary`);
      // `.first()`: the NPS header also heads a second, per-score card.
      const summaryOf = (type: string) =>
        page
          .getByTestId(`element-summary-header-${idOf(type)}`)
          .first()
          .locator("..");
      const answeredTypes = questions
        .map((question) => question.type as string)
        .filter((type) => type !== "cta");
      for (const type of answeredTypes) {
        await expect(summaryOf(type), type).toContainText("1 response");
      }
      await expect(summaryOf("openText")).toContainText("Open text answer");
      await expect(summaryOf("multipleChoiceSingle")).toContainText("Pro");
      await expect(summaryOf("multipleChoiceMulti")).toContainText("Integrations");
      await expect(summaryOf("ranking")).toContainText("Price");
      await expect(summaryOf("address")).toContainText("Main Street 1");
      await expect(summaryOf("contactInfo")).toContainText("Jane");
    });
  });

  test("shows every part of a card in the respondent's language", async ({ browser, page, users }) => {
    const user = await users.create({ skipSurveySeed: true });
    const workspaceId = requireWorkspaceId(user);
    const { surveyId, english, german } = await seedTwoLanguageSurvey(workspaceId, user.id);

    await test.step("?lang= opens the German survey", async () => {
      await page.goto(`/s/${surveyId}?lang=${german.code}`);
      const welcome = page.locator("#questionCard--1");
      await expect(welcome.getByText(german.welcomeHeadline)).toBeVisible();
      await expect(welcome.getByText(german.welcomeDescription)).toBeVisible();
      await welcome.getByRole("button", { name: german.next, exact: true }).click();

      const firstCard = page.locator("#questionCard-0");
      await expect(firstCard.getByText(german.firstQuestion, { exact: true })).toBeVisible();
      await firstCard.getByPlaceholder(german.placeholder).fill("Jana");
      await firstCard.getByRole("button", { name: german.next, exact: true }).click();

      const card = page.locator("#questionCard-1");
      await expect(card.getByText(german.headline, { exact: true })).toBeVisible();
      await expect(card.getByText(german.subheader, { exact: true })).toBeVisible();
      for (const option of german.options) {
        await expect(card.locator("label").filter({ hasText: option })).toBeVisible();
      }
      await expect(card.getByRole("button", { name: german.next, exact: true })).toBeVisible();
      await expect(card.getByRole("button", { name: german.back, exact: true })).toBeVisible();
      await expect(card.getByText(english.headline)).toBeHidden();
    });

    await test.step("the browser language picks the survey language when no ?lang= is given", async () => {
      await expectWelcomeHeadlineForGermanBrowser(browser, surveyId, true, german.welcomeHeadline);
      // With the setting off, the same German browser gets the default (English) language.
      await expectWelcomeHeadlineForGermanBrowser(browser, surveyId, false, english.welcomeHeadline);
    });
  });
});

const TWO_LANGUAGE_SURVEY = {
  english: {
    code: "en-US",
    welcomeHeadline: "Welcome to our survey",
    welcomeDescription: "It takes a minute.",
    headline: "Which plan are you on?",
    subheader: "Pick the one you pay for.",
    options: ["Free", "Pro"],
    firstQuestion: "What is your name?",
    placeholder: "Your name",
    next: "Next",
    back: "Back",
  },
  german: {
    code: "de-DE",
    welcomeHeadline: surveys.germanCreate.welcomeCard.headline,
    welcomeDescription: surveys.germanCreate.welcomeCard.description,
    headline: "Welchen Tarif nutzen Sie?",
    subheader: "Wählen Sie den, für den Sie bezahlen.",
    options: ["Kostenlos", "Profi"],
    firstQuestion: "Wie heißen Sie?",
    placeholder: "Ihr Name",
    next: surveys.germanCreate.next,
    back: surveys.germanCreate.back,
  },
};

/**
 * A survey with a welcome card and two questions, in English (default) and German. The second is the
 * one the spec reads in full: as a later card it has every part, a back button included.
 */
const seedTwoLanguageSurvey = async (workspaceId: string, userId: string) => {
  const { english, german } = TWO_LANGUAGE_SURVEY;
  const both = (key: Exclude<keyof typeof english, "code" | "options">) => ({
    default: english[key],
    [german.code]: german[key],
  });
  const nameBlock: TSurveyBlock = {
    id: createId(),
    name: "Name",
    buttonLabel: both("next"),
    elements: [
      {
        id: createId(),
        type: TSurveyElementTypeEnum.OpenText,
        headline: both("firstQuestion"),
        placeholder: both("placeholder"),
        required: false,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  };
  const planBlock: TSurveyBlock = {
    id: createId(),
    name: "Plan",
    buttonLabel: both("next"),
    backButtonLabel: both("back"),
    elements: [
      {
        id: createId(),
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: both("headline"),
        subheader: both("subheader"),
        required: true,
        shuffleOption: "none",
        choices: english.options.map((option, index) => ({
          id: createId(),
          label: { default: option, [german.code]: german.options[index] },
        })),
      },
    ],
  };
  const { id: surveyId } = await seedPublishedSurvey({
    workspaceId,
    userId,
    name: "Two languages",
    elements: "none",
    data: {
      blocks: [nameBlock, planBlock],
      endings: [
        { id: createId(), type: "endScreen", headline: { default: "Thanks!", [german.code]: "Danke!" } },
      ],
      welcomeCard: {
        enabled: true,
        headline: both("welcomeHeadline"),
        subheader: both("welcomeDescription"),
        buttonLabel: both("next"),
        timeToFinish: false,
        showResponseCount: false,
      },
    },
  });
  const [defaultLanguage, secondLanguage] = await Promise.all(
    [english.code, german.code].map((code) =>
      prisma.language.upsert({
        where: { workspaceId_code: { workspaceId, code } },
        update: {},
        create: { code, workspaceId },
      })
    )
  );
  await prisma.surveyLanguage.createMany({
    data: [
      { surveyId, languageId: defaultLanguage.id, default: true, enabled: true },
      { surveyId, languageId: secondLanguage.id, default: false, enabled: true },
    ],
  });
  return { surveyId, english, german };
};

/** Opens the survey without ?lang= in a browser that asks for German first. */
const expectWelcomeHeadlineForGermanBrowser = async (
  browser: Browser,
  surveyId: string,
  autoSelectLanguage: boolean,
  headline: string
) => {
  await prisma.survey.update({ where: { id: surveyId }, data: { autoSelectLanguage } });
  // The runner's default `locale` ("en-US") overrides an Accept-Language in extraHTTPHeaders, so
  // clear it for the header to reach the server as written.
  const germanBrowser = await browser.newContext({
    locale: undefined,
    extraHTTPHeaders: { "Accept-Language": "de-DE,de;q=0.9,en;q=0.8" },
  });
  try {
    const respondent = await germanBrowser.newPage();
    await respondent.goto(`/s/${surveyId}`);
    await expect(respondent.locator("#questionCard--1").getByText(headline, { exact: true })).toBeVisible();
  } finally {
    await germanBrowser.close();
  }
};

test.describe("Survey logic", () => {
  test("saves the rules built on the Flow tab", async ({ page, users }) => {
    const user = await users.create();
    await user.login();
    const params = surveys.createWithLogicAndSubmit;
    let surveyId = "";

    await test.step("build a survey with a rule on every block", async () => {
      await gotoSurveyList(page, user.workspaceId);
      surveyId = await createSurveyWithLogic(page, params);
      await page.getByRole("button", { name: "Save as draft", exact: true }).click();
      await expect(page.getByText("Changes saved.")).toBeVisible();
    });

    await test.step("the saved survey has every rule", async () => {
      const saved = await prisma.survey.findUniqueOrThrow({
        where: { id: surveyId },
        select: {
          blocks: true,
          embeddedDataLinks: {
            select: {
              storageKey: true,
              embeddedData: { select: { name: true, source: true, dataType: true } },
            },
          },
        },
      });
      expect(
        saved.embeddedDataLinks
          .map(({ embeddedData }) => embeddedData)
          .sort((a, b) => a.name.localeCompare(b.name))
      ).toEqual([
        { name: "score", source: "computed", dataType: "number" },
        { name: "secret", source: "computed", dataType: "string" },
      ]);

      const blocks = saved.blocks as unknown as TStoredBlock[];
      expect(blocks.map((block) => block.elements.map((element) => element.type))).toEqual([
        [TSurveyElementTypeEnum.OpenText],
        [TSurveyElementTypeEnum.MultipleChoiceSingle],
        [TSurveyElementTypeEnum.Rating],
        [TSurveyElementTypeEnum.Matrix],
        [TSurveyElementTypeEnum.CTA],
        [TSurveyElementTypeEnum.Date],
      ]);

      // The rules, with every id read back as the name an author sees.
      const fieldNames = new Map(
        saved.embeddedDataLinks.map((link) => [link.storageKey, link.embeddedData.name])
      );
      const elements = blocks.flatMap((block) => block.elements);
      const headlineOf = (id: string) =>
        plain(elements.find((element) => element.id === id)?.headline.default);
      const choiceLabels = new Map(
        elements.flatMap((element) =>
          ((element.choices ?? []) as { id: string; label: TStoredI18n }[]).map(
            (choice) => [choice.id, plain(choice.label.default)] as const
          )
        )
      );
      const describeCondition = (condition: TStoredCondition | TStoredGroup): string => {
        if ("connector" in condition) {
          return `(${condition.conditions.map(describeCondition).join(` ${condition.connector} `)})`;
        }
        const { leftOperand, operator, rightOperand } = condition;
        const left =
          leftOperand.type === "variable" ? fieldNames.get(leftOperand.value) : headlineOf(leftOperand.value);
        if (!rightOperand) return `${left} ${operator}`;
        const right = Array.isArray(rightOperand.value)
          ? `[${rightOperand.value.map((id) => choiceLabels.get(id)).join(", ")}]`
          : String(rightOperand.value);
        // A literal reads as itself; any other operand (an answer, a field) names its source, so a rule
        // saved against a reference instead of the typed value cannot pass.
        return `${left} ${operator} ${rightOperand.type === "static" ? right : `${rightOperand.type}:${right}`}`;
      };
      const describeAction = (action: Record<string, unknown>): string => {
        if (action.objective === "requireAnswer") return `require ${headlineOf(action.target as string)}`;
        if (action.objective === "jumpToBlock") {
          return `jump to ${blocks.find((block) => block.id === action.target)?.name}`;
        }
        const { type, value } = action.value as { type: string; value: unknown };
        const operand = type === "static" ? JSON.stringify(value) : `${type}:${JSON.stringify(value)}`;
        return `${fieldNames.get(action.variableId as string)} ${action.operator as string} ${operand}`;
      };
      const { openTextQuestion, singleSelectQuestion, ratingQuestion, matrix, ctaQuestion, date } = params;

      expect(
        blocks.map((block) =>
          (block.logic ?? []).map((rule) => ({
            if: describeCondition(rule.conditions),
            then: rule.actions.map(describeAction),
          }))
        )
      ).toEqual([
        [
          {
            if: `(${openTextQuestion.question} isSubmitted)`,
            then: ["score assign 1", `require ${singleSelectQuestion.question}`, 'secret assign "This "'],
          },
        ],
        [
          {
            if: `(${singleSelectQuestion.question} equalsOneOf [${singleSelectQuestion.options.join(", ")}])`,
            then: ["jump to Block 4", "score add 1", 'secret concat "is "'],
          },
        ],
        [
          {
            if: `(${ratingQuestion.question} isGreaterThanOrEqual 3)`,
            then: ["score add 1", 'secret concat "a secret "'],
          },
        ],
        [
          {
            if: `(${matrix.question} isCompletelySubmitted)`,
            then: ["score add 1", 'secret concat "tests"', `require ${ctaQuestion.question}`],
          },
        ],
        [
          {
            if: `(${ctaQuestion.question} isNotClicked or (${ctaQuestion.question} isClicked and secret contains test))`,
            then: ["score add 1"],
          },
        ],
        [
          {
            if: `(${date.question} equals ${localIsoDate(new Date())})`,
            then: ["score add 1", "score multiply 2"],
          },
        ],
      ]);
    });
  });

  test("computes its fields while a respondent answers", async ({ page, users }) => {
    const user = await users.create({ skipSurveySeed: true });
    const workspaceId = requireWorkspaceId(user);
    const { surveyId } = await seedLogicSurvey(workspaceId, user.id);

    await test.step("answer the survey; the rules jump over a question", async () => {
      await page.goto(`/s/${surveyId}`);
      const nameCard = page.locator("#questionCard-0");
      await nameCard.getByRole("textbox").fill("Jane");
      await nameCard.getByRole("button", { name: "Next" }).click();

      // Optional in the survey, required by the first rule.
      const planCard = page.locator("#questionCard-1");
      await expect(planCard.getByText(LOGIC_SURVEY.plan.headline)).toBeVisible();
      await planCard.getByRole("button", { name: "Next" }).click();
      await expect(planCard.getByRole("radiogroup")).toHaveAttribute("aria-invalid", "true");
      await planCard.locator("label").filter({ hasText: LOGIC_SURVEY.plan.options[0] }).click();
      await planCard.getByRole("button", { name: "Next" }).click();

      const featuresCard = page.locator("#questionCard-2");
      for (const option of LOGIC_SURVEY.features.options) {
        await featuresCard.locator("label").filter({ hasText: option }).click();
      }
      await featuresCard.getByRole("button", { name: "Next" }).click();

      const ratingCard = page.locator("#questionCard-4");
      await expect(ratingCard.getByText(LOGIC_SURVEY.rating.headline)).toBeVisible();
      await expect(page.getByText(LOGIC_SURVEY.skipped.headline)).toBeHidden();
      await ratingCard.locator('label:has(input[value="4"])').click();
      await ratingCard.getByRole("button", { name: "Finish" }).click();
      await expect(page.getByText(LOGIC_SURVEY.ending)).toBeVisible();
    });

    await test.step("the responses table shows the computed fields", async () => {
      await user.login();
      await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/responses`);
      const responseTable = page.getByTestId("response-table").locator("table");
      await expect(responseTable.getByRole("columnheader", { name: /^score$/i })).toBeVisible();
      await expect(responseTable.getByRole("columnheader", { name: /^secret$/i })).toBeVisible();
      await expect(
        responseTable.getByRole("cell", { name: String(LOGIC_SURVEY.expected.score), exact: true })
      ).toBeVisible();
      await expect(
        responseTable.getByRole("cell", { name: LOGIC_SURVEY.expected.secret, exact: true })
      ).toBeVisible();
    });
  });
});

test("opens responses and contacts from the summary with the keyboard", async ({ page, users }) => {
  const user = await users.create({ skipSurveySeed: true });
  if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
  const workspaceId = user.workspaceId;
  const elementId = createId();
  const block: TSurveyBlock = {
    id: createId(),
    name: "Feedback",
    elements: [
      {
        id: elementId,
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "How was your visit?" },
        required: false,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  };
  const email = "respondent@example.com";
  const answer = "The instructions were easy to follow.";
  const [survey, contact] = await Promise.all([
    seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      name: "Visit feedback",
      elements: "none",
      data: { blocks: [block] },
    }),
    prisma.contact.create({
      data: {
        workspaceId,
        attributes: {
          create: {
            value: email,
            attributeKey: { connect: { key_workspaceId: { key: "email", workspaceId } } },
          },
        },
      },
    }),
  ]);
  await seedResponse({
    surveyId: survey.id,
    data: { [elementId]: answer },
    extra: { contactId: contact.id, contactAttributes: { email } },
  });

  await user.login();
  await page.goto(`/workspaces/${workspaceId}/surveys/${survey.id}/summary`);
  const row = page.getByRole("button", { name: "Open response details" }).filter({ hasText: answer });
  const responseDialog = page.getByRole("dialog", { name: "Response", exact: true });

  await test.step("Enter and Space on the response row open its details", async () => {
    for (const key of ["Enter", "Space"]) {
      // The server renders the row before its keyboard handler hydrates.
      await expect(async () => {
        if (!(await responseDialog.isVisible())) await row.press(key, { timeout: 3000 });
        await expect(responseDialog).toBeVisible({ timeout: 3000 });
      }).toPass({ timeout: 15000 });
      await expect(responseDialog.getByText(answer, { exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(responseDialog).toBeHidden();
    }
  });

  await test.step("Tab into the contact link and follow it with Enter", async () => {
    const contactLink = row.getByRole("link", { name: email });
    await row.focus();
    await page.keyboard.press("Tab");
    await expect(contactLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`/workspaces/${workspaceId}/contacts/${contact.id}`);
    await expect(page.getByRole("heading", { name: email, exact: true })).toBeVisible();
    await expect(responseDialog).toBeHidden();
  });
});

// One card with two upload questions and a text question. Seeded through Prisma because the editor
// puts each new question on its own card, and the race below needs them on the same one.
const seedOverlappingUploadsSurvey = async (workspaceId: string, userId: string) => {
  const ids = { multiUpload: createId(), singleUpload: createId(), text: createId() };
  const block: TSurveyBlock = {
    id: createId(),
    name: "Block 1",
    elements: [
      {
        id: ids.multiUpload,
        type: TSurveyElementTypeEnum.FileUpload,
        headline: { default: "Upload your photos" },
        required: false,
        allowMultipleFiles: true,
      },
      {
        id: ids.singleUpload,
        type: TSurveyElementTypeEnum.FileUpload,
        headline: { default: "Upload your ticket" },
        required: false,
        allowMultipleFiles: false,
      },
      {
        id: ids.text,
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Anything else?" },
        required: false,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  };
  const endings: TSurveyEnding[] = [
    { id: createId(), type: "endScreen", headline: { default: "Thank you!" } },
  ];

  const survey = await seedPublishedSurvey({
    workspaceId,
    userId,
    name: "Overlapping uploads",
    elements: "none",
    data: {
      blocks: [block],
      endings,
    },
  });
  return { surveyId: survey.id, ...ids };
};

const pngFile = (name: string) => ({ name, mimeType: "image/png", buffer: Buffer.from(name) });

test.describe("Overlapping file uploads", () => {
  // ENG-3945: an upload that finished after others wrote back the answers from when it started,
  // dropping the files that had landed since and undoing text typed in the meantime.
  test("keeps every answer when uploads on one card finish out of order", async ({ page, users }) => {
    const user = await users.create({ skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
    const { surveyId, multiUpload, singleUpload, text } = await seedOverlappingUploadsSurvey(
      user.workspaceId,
      user.id
    );

    // Holds first.png's upload until the test releases it, so it finishes after the others.
    // Registered after the storage mock in beforeEach, so it runs first and then hands over to it.
    let markFirstUploadHeld = () => {};
    let releaseFirstUpload = () => {};
    const firstUploadHeld = new Promise<void>((resolve) => (markFirstUploadHeld = resolve));
    const firstUploadReleased = new Promise<void>((resolve) => (releaseFirstUpload = resolve));
    await page.route("**/api/v1/client/*/storage", async (route) => {
      const payload = route.request().postDataJSON() as { fileName?: string } | null;
      if (payload?.fileName === "first.png") {
        markFirstUploadHeld();
        await firstUploadReleased;
      }
      await route.fallback();
    });

    const multiUploadQuestion = page.locator(`div[id="${multiUpload}"]`);
    const singleUploadQuestion = page.locator(`div[id="${singleUpload}"]`);
    const textInput = page.getByRole("textbox", { name: "Anything else?" });

    await test.step("start an upload, then answer the rest of the card while it runs", async () => {
      await page.goto(`/s/${surveyId}`);
      await textInput.fill("typed before the uploads");

      await multiUploadQuestion.locator('input[type="file"]').setInputFiles(pngFile("first.png"));
      await firstUploadHeld;

      await singleUploadQuestion.locator('input[type="file"]').setInputFiles(pngFile("second.png"));
      await expect(singleUploadQuestion.getByRole("button", { name: "Delete second.png" })).toBeVisible();
      await multiUploadQuestion.locator('input[type="file"]').setInputFiles(pngFile("third.png"));
      await expect(multiUploadQuestion.getByRole("button", { name: "Delete third.png" })).toBeVisible();

      await textInput.fill("typed during the upload");
    });

    await test.step("the late upload keeps everything answered since it started", async () => {
      releaseFirstUpload();
      await expect(multiUploadQuestion.getByRole("button", { name: "Delete first.png" })).toBeVisible();

      await expect(multiUploadQuestion.getByRole("button", { name: "Delete third.png" })).toBeVisible();
      await expect(singleUploadQuestion.getByRole("button", { name: "Delete second.png" })).toBeVisible();
      await expect(textInput).toHaveValue("typed during the upload");
    });

    await test.step("the saved response has every answer", async () => {
      await page.getByRole("button", { name: "Finish" }).click();
      await expect(page.getByText("Thank you!")).toBeVisible();

      await expect
        .poll(async () => {
          const response = await prisma.response.findFirst({ where: { surveyId }, select: { data: true } });
          return response?.data;
        })
        .toEqual(
          expect.objectContaining({
            [multiUpload]: [expect.stringContaining("third.png"), expect.stringContaining("first.png")],
            [singleUpload]: [expect.stringContaining("second.png")],
            [text]: "typed during the upload",
          })
        );
    });
  });
});

// Photo optimization on File Upload questions (ENG-6863): with "Optimize photos" on, the survey bundle
// shrinks a photo in a Blob worker before it uploads. The rules are unit-tested with the worker faked
// (`packages/surveys/src/lib/photo-optimization`); only a real browser decodes, resizes and encodes, and
// only a real CSP blocks the worker, so these tests check the bytes that reach the mock storage. The
// fixture is a synthetic 3000x2000 JPEG with Exif and GPS made for this test (ENG-8303), not a real photo.
const PHOTO_NAME = "photo-optimization-3000x2000-gps.jpg";
const PHOTO = readFileSync(path.resolve(__dirname, "fixtures", PHOTO_NAME));
const PHOTO_HEADLINE = "Upload a photo of the receipt";

const photoUploadQuestion = () => ({
  id: createId(),
  type: "fileUpload",
  headline: i18nValue(PHOTO_HEADLINE),
  required: true,
  allowMultipleFiles: false,
  optimizePhotos: true,
});

/**
 * Walks a JPEG's markers up to the start of the image data: the frame size from the SOF segment, and how
 * many APP1 segments (Exif, which holds GPS, and XMP) it carries.
 */
const readJpeg = (bytes: Buffer): { width: number; height: number; app1Segments: number } => {
  if (bytes.readUInt16BE(0) !== 0xffd8) throw new Error("not a JPEG");
  let offset = 2;
  let app1Segments = 0;
  let size: { width: number; height: number } | null = null;
  while (offset + 4 <= bytes.length) {
    const marker = bytes.readUInt16BE(offset);
    if (marker === 0xffda) break; // Start of scan: no more headers.
    const length = bytes.readUInt16BE(offset + 2);
    if (marker === 0xffe1) app1Segments++;
    // SOF0 to SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)) {
      size = { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  if (!size) throw new Error("no frame header");
  return { ...size, app1Segments };
};

// The uploaded-file row (with its Delete button) only renders once the upload has answered, so it is the
// wait for the upload, and by then the mock storage has captured it.
const expectPhotoUploaded = (scope: Page | Locator) =>
  expect(scope.getByRole("button", { name: `Delete ${PHOTO_NAME}` })).toBeVisible({ timeout: CARD_TIMEOUT });

const pickPhoto = (page: Page) =>
  page
    .locator('input[type="file"]')
    .setInputFiles({ name: PHOTO_NAME, mimeType: "image/jpeg", buffer: PHOTO });

test.describe("Photo optimization on File Upload questions", () => {
  test("a large photo uploads smaller, at the long-edge limit, without Exif or GPS", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    const question = photoUploadQuestion();
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: [question] as unknown as TLegacyQuestions,
    });
    const uploads: CapturedStorageUpload[] = [];
    await helper.mockStorageUploads(page, { onUpload: (upload) => uploads.push(upload) });

    await test.step("pick the photo on the link survey and finish it", async () => {
      await page.goto(`/s/${surveyId}`);
      await expect(page.getByText(PHOTO_HEADLINE)).toBeVisible({ timeout: CARD_TIMEOUT });
      await pickPhoto(page);
      await expectPhotoUploaded(page);
      expect(uploads).toHaveLength(1);
      await advanceButton(page, "Finish").click();
      await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
    });

    await test.step("the uploaded bytes are the optimized photo", async () => {
      // Guards the fixture: a photo already small or without Exif would make the checks below pass anyway.
      expect(readJpeg(PHOTO)).toEqual({ width: 3000, height: 2000, app1Segments: 1 });

      expect(uploads[0].bytes.length).toBeLessThan(PHOTO.length);
      expect(readJpeg(uploads[0].bytes)).toEqual({
        width: PHOTO_MAX_LONG_EDGE,
        height: 1707,
        app1Segments: 0,
      });
      // A JPEG keeps its own name; only HEIC and WebP are renamed to `.jpg`.
      expect(uploads[0].fileName).toBe(PHOTO_NAME);
      expect(uploads[0].fileType).toBe("image/jpeg");
    });

    await test.step("the response stores the uploaded file", async () => {
      await pollStoredResponse(
        surveyId,
        (response) => ({ finished: response.finished, answer: response.data[question.id] }),
        "the finished response with the uploaded file was not stored"
      ).toEqual({
        finished: true,
        answer: [expect.stringMatching(new RegExp(`/${encodeURIComponent(PHOTO_NAME)}$`))],
      });
    });
  });

  test.describe("on a host page whose CSP blocks workers", () => {
    let hostPage: SdkHostPage;
    let workspaceId = "";

    test.beforeAll(async () => {
      // The default host CSP has no `worker-src`, and its `script-src` does not allow `blob:`.
      hostPage = await serveSdkHostPage({
        appUrl: configuredAppUrl(),
        getWorkspaceId: () => workspaceId,
        scriptPath: "/js/sdk/web.umd.cjs",
      });
    });

    test.afterAll(async () => {
      await hostPage.close();
    });

    test("the original photo uploads and the survey finishes", async ({ page, users }) => {
      const owner = await createSurveyOwner(users);
      workspaceId = owner.workspaceId;
      const question = photoUploadQuestion();
      const { id: surveyId, actionKey } = await seedPublishedSurvey({
        workspaceId,
        userId: owner.user.id,
        type: "app",
        elements: [question] as unknown as TLegacyQuestions,
      });
      if (!actionKey) throw new Error("seedPublishedSurvey did not return an action key");

      const uploads: CapturedStorageUpload[] = [];
      await helper.mockStorageUploads(page, { onUpload: (upload) => uploads.push(upload) });
      await collectCspViolations(page);
      const widget = page.locator("#formbricks-modal-container");

      await test.step("open the app survey on the host page and pick the photo", async () => {
        await page.goto(hostPage.url);
        await page.waitForFunction(() => Boolean((window as unknown as { formbricks?: unknown }).formbricks));
        await page.evaluate(
          (key) =>
            (
              window as unknown as { formbricks: { track: (code: string) => Promise<void> } }
            ).formbricks.track(key),
          actionKey
        );
        await expect(widget.getByText(PHOTO_HEADLINE)).toBeVisible({ timeout: CARD_TIMEOUT });

        await pickPhoto(page);
        await expectPhotoUploaded(widget);
      });

      await test.step("the original bytes upload, after the policy blocked the worker", async () => {
        expect(uploads).toHaveLength(1);
        expect(uploads[0].fileName).toBe(PHOTO_NAME);
        expect(uploads[0].bytes.equals(PHOTO)).toBe(true);

        // Proves the optimizer did try: without the attempt there is no violation, and the bytes above would
        // match for the wrong reason. The worker is the only thing this page's policy blocks.
        const directives = await page.evaluate(() =>
          (
            window as unknown as { __cspViolations: { directive: string; blockedURI: string }[] }
          ).__cspViolations.map(({ directive, blockedURI }) => `${directive} ${blockedURI}`)
        );
        expect(directives.length).toBeGreaterThan(0);
        expect(new Set(directives)).toEqual(new Set(["worker-src blob"]));
      });

      await test.step("the survey finishes and stores the original photo", async () => {
        await widget.getByRole("button", { name: "Finish" }).click();
        await pollStoredResponse(
          surveyId,
          (response) => ({ finished: response.finished, answer: response.data[question.id] }),
          "the finished response with the original photo was not stored"
        ).toEqual({
          finished: true,
          answer: [expect.stringMatching(new RegExp(`/${encodeURIComponent(PHOTO_NAME)}$`))],
        });
      });
    });
  });
});

test.describe("Publishing a survey with errors", () => {
  test("counts the error, lists it, jumps to its field, and publishes once it is fixed", async ({
    page,
    users,
  }) => {
    const user = await users.create();
    await user.login();
    await gotoSurveyList(page, user.workspaceId);
    await createSurveyFromScratch(page);

    const headline = page.locator('[data-issue-field$=":headline"] .editor-input').first();
    const badge = page.getByRole("button", { name: helper.EDITOR_ERRORS_BADGE_NAME });
    const activate = page.getByRole("button", { name: "Activate", exact: true });
    const seededHeadline = "What would you like to know?";
    const previewHeadline = page
      .getByTestId("fb__surveys__auto-close-wrapper-test")
      .getByText(seededHeadline);

    await test.step("the editor and its preview show the survey, with no badge", async () => {
      // ENG-8246: the preview renders only once its renderer script has loaded, which can finish after the
      // fill below. Until then the old headline is absent from it, so the next step's wait for it to go would
      // pass at once, and Activate would be clicked before the edit reached the survey and check the unedited
      // one. The editor wait is the same guard `fillRichTextEditor` has: it loads its text after it mounts,
      // and a fill that lands before that is overwritten.
      await expect(headline).toHaveText(seededHeadline);
      await expect(previewHeadline).toBeVisible();
      await expect(badge).toBeHidden();
    });

    await test.step("an emptied question headline stops the publish and the badge counts it", async () => {
      await headline.fill("");
      // The live preview re-renders after the edit, and may move focus to its own first control when it is
      // done. Waiting for it to show the empty headline settles that before anything below is clicked, and
      // the editor reads the survey as it was when the edit settled.
      await expect(previewHeadline).toBeHidden();

      // Nothing is flagged before an attempt: errors show only after a refused Activate.
      await expect(badge).toBeHidden();

      await activate.click();
      await expect(badge).toHaveText("1 error found");
      await expect(activate).toHaveAttribute("aria-disabled", "true");
    });

    await test.step("the disabled Activate says why", async () => {
      // The click that was refused left the pointer on Activate, which closes its tooltip: leave and come back.
      await page.mouse.move(0, 0);
      await activate.hover();
      await expect(page.getByText("Please resolve all errors to activate the survey").first()).toBeVisible();
    });

    await test.step("the list can be opened and entered from the keyboard", async () => {
      await badge.focus();
      await page.keyboard.press("Enter");
      const list = page.getByRole("dialog", { name: "1 error found" });
      const firstError = list.getByRole("button", { name: "Enter a question" });
      await expect(firstError).toBeFocused();

      // The list is not closed by the first Tab, which stays inside it; Escape closes it.
      await page.keyboard.press("Tab");
      await expect(list).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden();
    });

    await test.step("the badge lists it, and the list goes to the field", async () => {
      await badge.hover();
      await page.getByRole("button", { name: "Enter a question" }).click();
      await expect(headline).toBeFocused();
    });

    await test.step("fixing it clears the badge and the survey publishes", async () => {
      await helper.fillRichTextEditor(page, "Question*", "How was it?");
      await expect(badge).toBeHidden();

      await helper.publishSurvey(page);
    });
  });
});

test.describe("Renaming an option on a live survey (ADR 0069)", () => {
  // A live survey with responses shows the caution alert in the menu bar (and an instance without file
  // storage a second alert), which at the default width wrap Save out of reach.
  test.use({ viewport: { width: 1920, height: 1080 } });

  test("an editor unlocks an option's text, renames it, and earlier answers still count on it", async ({
    page,
    users,
  }) => {
    const user = await users.create();
    await user.login();
    const workspaceId = user.workspaceId!;
    const headline = "Which fruit do you like?";
    const survey = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: [
        {
          id: "fruit",
          type: "multipleChoiceSingle",
          headline: { default: headline },
          required: true,
          shuffleOption: "none",
          choices: [
            { id: "apple", label: { default: "Apple" } },
            // ADR 0069: Banana was once called Pear, so Pear is not free for another option.
            { id: "banana", label: { default: "Banana" }, earlierLabels: { default: ["Pear"] } },
          ],
        },
      ] as never,
    });
    await seedResponse({ surveyId: survey.id, data: { fruit: "Apple" } });

    const firstOption = page.locator("#choice-0");

    await test.step("the option's text is locked until the editor confirms the unlock", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys/${survey.id}/edit`);
      await expect(firstOption).toBeDisabled();

      await page.getByTestId("published-lock-optionText").first().click();
      await expect(page.getByText("Unlock this text?")).toBeVisible();
      await page.getByRole("button", { name: "Unlock", exact: true }).click();
      await expect(firstOption).toBeEnabled();
    });

    await test.step("a text another option had is refused on the option's own input", async () => {
      await firstOption.clear();
      await firstOption.pressSequentially("Pear");
      await expect(page.locator("#survey-preview").getByText("Pear", { exact: true })).toBeVisible();
      await page.locator("[data-save-button]").click();
      await expect(page.getByRole("button", { name: "1 error found" })).toBeVisible();
      await expect(
        page.getByText("“Pear” is or was the text of the option “Banana” in this question.", { exact: false })
      ).toBeVisible();
      await expect(page.getByRole("region", { name: /^Something went wrong/ })).toHaveCount(0);
    });

    await test.step("the renamed text saves", async () => {
      await firstOption.clear();
      await firstOption.pressSequentially("Green apple");
      // The option input hands its text to the editor after a short debounce; the preview shows it then.
      await expect(page.locator("#survey-preview").getByText("Green apple", { exact: true })).toBeVisible();
      await page.locator("[data-save-button]").click();
      await expect(page.getByText("Changes saved")).toBeVisible();
    });

    await test.step("the earlier answer still counts on the renamed option", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys/${survey.id}/summary`);
      await expect(page.getByText("Green apple", { exact: true })).toBeVisible();
      await expect(page.getByText("1 selection", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("100%")).toBeVisible();
    });
  });
});

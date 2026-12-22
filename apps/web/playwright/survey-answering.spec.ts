import { createId } from "@paralleldrive/cuid2";
import { type Browser, type Locator, type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { type TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { surveys } from "@/playwright/utils/mock";
import { test } from "./lib/fixtures";
import { runChoiceProvenanceJourney } from "./utils/choice-provenance";
import { mockStorageUploads } from "./utils/helper";
import { buildKitchenSinkQuestions, i18nValue } from "./utils/kitchen-sink";
import { SEEDED_ENDING_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";
import { localIsoDate, requireWorkspaceId } from "./utils/survey-fixtures";

// Uploads in the editor and on the survey link are answered by this mock, so no test here needs the
// workspace's real file storage.
test.beforeEach(async ({ page }) => {
  await mockStorageUploads(page);
});

// The matrix radio input is visually hidden (sr-only), so it never becomes actionable itself;
// its wrapping <label> is the visible control. Click the label, then assert the radio state.
const checkMatrixRadio = async (page: Page, name: string) => {
  const radio = page.getByRole("radio", { name });
  await radio.locator("..").click();
  await expect(radio).toBeChecked();
};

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

test("respondent choice identities survive matching labels and ranking moves", async ({ page, users }) => {
  await runChoiceProvenanceJourney(page, users);
});

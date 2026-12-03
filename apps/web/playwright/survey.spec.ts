import { createId } from "@paralleldrive/cuid2";
import { type Locator, type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { type Prisma } from "@formbricks/database/prisma";
import { type TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { surveys } from "@/playwright/utils/mock";
import { type Fixtures, test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import * as helper from "./utils/helper";
import { createSurvey, createSurveyFromScratch, createSurveyWithLogic } from "./utils/helper";
import { buildKitchenSinkQuestions, i18nValue } from "./utils/kitchen-sink";
import {
  SEEDED_ENDING_HEADLINE,
  type TLegacyQuestions,
  seedPublishedSurvey,
  seedResponse,
} from "./utils/seed";

test.beforeEach(async ({ page }) => {
  await helper.mockStorageUploads(page);
});

/** A stored rich-text field (`<p class="fb-editor-paragraph">…`) as the text a respondent reads. */
const plainText = (value: unknown): string =>
  typeof value === "string" ? value.replaceAll(/<[^>]+>/g, "").trim() : "";

type TStoredElement = Record<string, unknown> & { type: string };

const storedElements = async (surveyId: string) => {
  const survey = await prisma.survey.findUniqueOrThrow({
    where: { id: surveyId },
    select: { welcomeCard: true, blocks: true },
  });
  const blocks = survey.blocks as unknown as { elements: TStoredElement[]; logic?: unknown[] }[];
  return { welcomeCard: survey.welcomeCard as Record<string, unknown>, blocks };
};

const defaultOf = (value: unknown): string => plainText((value as { default?: string } | undefined)?.default);
const labelsOf = (list: unknown): string[] =>
  ((list ?? []) as { label: unknown }[]).map((entry) => defaultOf(entry.label));

const editorSurveyId = (page: Page): string => {
  const surveyId = /\/surveys\/([^/]+)\/edit/.exec(page.url())?.[1];
  if (!surveyId) throw new Error(`Unable to parse surveyId from ${page.url()}`);
  return surveyId;
};

const saveAsDraft = async (page: Page) => {
  await page.getByRole("button", { name: "Save as draft", exact: true }).click();
  await expect(page.getByText("Changes saved.")).toBeVisible();
};

// The matrix radio input is visually hidden (sr-only), so it never becomes actionable itself;
// its wrapping <label> is the visible control. Click the label, then assert the radio state.
const checkMatrixRadio = async (page: Page, name: string) => {
  const radio = page.getByRole("radio", { name });
  await radio.locator("..").click();
  await expect(radio).toBeChecked();
};

const questionCard = (page: Page, index: number): Locator => page.locator(`#questionCard-${index}`);
const next = (page: Page, index: number, name = "Next") =>
  questionCard(page, index).getByRole("button", { name, exact: true }).click();

test.describe("Authoring a survey in the editor", () => {
  test("a welcome card and five element types are saved as built", async ({ page, users }) => {
    const user = await users.create();
    await user.login();
    await gotoSurveyList(page, user.workspaceId);

    const params = surveys.createAndSubmit;
    await createSurvey(page, params);
    await saveAsDraft(page);

    const { welcomeCard, blocks } = await storedElements(editorSurveyId(page));
    expect({
      enabled: welcomeCard.enabled,
      headline: defaultOf(welcomeCard.headline),
      subheader: defaultOf(welcomeCard.subheader),
    }).toEqual({
      enabled: true,
      headline: params.welcomeCard.headline,
      subheader: params.welcomeCard.description,
    });

    const elements = blocks.flatMap((block) => block.elements);
    expect(elements.map((element) => [element.type, defaultOf(element.headline)])).toEqual([
      ["openText", params.openTextQuestion.question],
      ["multipleChoiceSingle", params.singleSelectQuestion.question],
      ["rating", params.ratingQuestion.question],
      ["pictureSelection", params.pictureSelectQuestion.question],
      ["matrix", params.matrix.question],
    ]);
    const [openText, singleSelect, rating, pictureSelection, matrix] = elements;

    expect(defaultOf(openText.subheader)).toBe(params.openTextQuestion.description);
    expect(defaultOf(openText.placeholder)).toBe(params.openTextQuestion.placeholder);
    expect(labelsOf(singleSelect.choices)).toEqual([...params.singleSelectQuestion.options, "Other"]);
    expect([defaultOf(rating.lowerLabel), defaultOf(rating.upperLabel)]).toEqual([
      params.ratingQuestion.lowLabel,
      params.ratingQuestion.highLabel,
    ]);
    // Alt text only on the first choice: the second keeps the positional fallback (ENG-3417).
    const pictureChoices = pictureSelection.choices as { imageUrl: string; imageAltText?: unknown }[];
    expect(pictureChoices).toHaveLength(2);
    expect(pictureChoices.map((choice) => defaultOf(choice.imageAltText))).toEqual([
      params.pictureSelectQuestion.firstChoiceAltText,
      "",
    ]);
    expect(labelsOf(matrix.rows)).toEqual(params.matrix.rows);
    expect(labelsOf(matrix.columns)).toEqual(params.matrix.columns);
  });

  test("logic built on the Flow tab is saved with its conditions and calculations", async ({
    page,
    users,
  }) => {
    const user = await users.create();
    await user.login();
    await gotoSurveyList(page, user.workspaceId);

    await createSurveyWithLogic(page, surveys.createWithLogicAndSubmit);
    await saveAsDraft(page);
    const surveyId = editorSurveyId(page);

    const survey = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: { blocks: true, variables: true },
    });
    const variables = survey.variables as { id: string; name: string; type: string }[];
    expect(variables.map(({ name, type }) => ({ name, type }))).toEqual([
      { name: "score", type: "number" },
      { name: "secret", type: "text" },
    ]);
    const nameOfVariable = Object.fromEntries(variables.map((variable) => [variable.id, variable.name]));

    type TCondition = {
      operator?: string;
      connector?: string;
      conditions?: TCondition[];
      rightOperand?: { value: unknown };
    };
    type TAction = {
      objective: string;
      operator?: string;
      variableId?: string;
      target?: string;
      value?: { value: unknown };
    };
    const blocks = survey.blocks as unknown as {
      elements: { id: string; type: string }[];
      logic?: { conditions: TCondition; actions: TAction[] }[];
    }[];
    const typeOfElement = Object.fromEntries(
      blocks.flatMap((block) => block.elements.map((element) => [element.id, element.type]))
    );
    // The rules as an author reads them: the condition tree by operator and connector, and each action
    // by what it sets (or requires) and with what.
    const shapeOf = (condition: TCondition): unknown =>
      condition.conditions
        ? { [condition.connector ?? "and"]: condition.conditions.map(shapeOf) }
        : condition.operator;
    const describeAction = (action: TAction): string =>
      action.objective === "requireAnswer"
        ? `require ${typeOfElement[action.target ?? ""]}`
        : `${nameOfVariable[action.variableId ?? ""]} ${action.operator} ${JSON.stringify(action.value?.value)}`;

    expect(
      blocks.map((block) =>
        (block.logic ?? []).map((rule) => ({
          when: shapeOf(rule.conditions),
          then: rule.actions.map(describeAction),
        }))
      )
    ).toEqual([
      [
        {
          when: { and: ["isSubmitted"] },
          then: ["score assign 1", "require multipleChoiceSingle", 'secret assign "This "'],
        },
      ],
      [{ when: { and: ["equalsOneOf"] }, then: ["score add 1", 'secret concat "is "'] }],
      // The rating card has no rule of its own: it is there for the NPS rule to read.
      [],
      [
        {
          when: {
            and: ["isGreaterThan", "isLessThan", { or: ["isLessThanOrEqual", "isSubmitted"] }],
          },
          then: ["score add 1"],
        },
      ],
    ]);
  });
});

/**
 * Every renderable element type a respondent answers on one link survey: the kitchen sink, plus the
 * four types it leaves out (NPS, consent, address, contact info). Seeded, because building it is the
 * authoring test's subject.
 */
const buildEveryTypeQuestions = (baseURL: string) => {
  const field = (placeholder: string | null) =>
    placeholder === null
      ? { show: false, required: false, placeholder: i18nValue("") }
      : { show: true, required: true, placeholder: i18nValue(placeholder) };
  return [
    ...buildKitchenSinkQuestions(baseURL),
    {
      id: createId(),
      type: "nps",
      headline: i18nValue("How likely are you to recommend us?"),
      required: true,
      lowerLabel: i18nValue("Not likely"),
      upperLabel: i18nValue("Very likely"),
    },
    {
      id: createId(),
      type: "consent",
      headline: i18nValue("Terms"),
      label: i18nValue("I agree to the terms"),
      required: true,
    },
    {
      id: createId(),
      type: "address",
      headline: i18nValue("Where do you live?"),
      required: true,
      addressLine1: field("Address Line 1"),
      addressLine2: field(null),
      city: field("City"),
      state: field(null),
      zip: field("Zip"),
      country: field(null),
    },
    {
      id: createId(),
      type: "contactInfo",
      headline: i18nValue("How can we reach you?"),
      required: true,
      firstName: field("First Name"),
      lastName: field(null),
      email: field("Email"),
      phone: field(null),
      company: field(null),
    },
  ];
};

test.describe("Responding to every element type", () => {
  test("a respondent answers every type, and the response is stored and summarized", async ({
    page,
    users,
    baseURL,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
    const questions = buildEveryTypeQuestions(baseURL ?? "");
    const idOf = Object.fromEntries(questions.map((question) => [question.type, question.id]));
    const picture = questions.find((question) => question.type === "pictureSelection") as
      | { choices: { id: string }[] }
      | undefined;
    if (!picture) throw new Error("The every-type survey has no picture selection");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId: user.workspaceId,
      userId: user.id,
      elements: questions as unknown as TLegacyQuestions,
    });

    await test.step("answer every card", async () => {
      await page.goto(`/s/${surveyId}`);

      await questionCard(page, 0).getByRole("textbox").fill("Every type answer");
      await next(page, 0);

      await questionCard(page, 1).locator("label").filter({ hasText: "Pro" }).click();
      await next(page, 1);

      for (const feature of ["Surveys", "Integrations"]) {
        await questionCard(page, 2).locator("label").filter({ hasText: feature }).click();
      }
      await next(page, 2);

      // Click on the label instead of the radio to avoid the star SVG intercepting pointer events.
      await questionCard(page, 3).locator('label:has(input[value="4"])').click();
      await next(page, 3);

      for (const item of ["Reliability", "Speed", "Support"]) {
        await questionCard(page, 4)
          .getByRole("button", { name: `Add ${item} to ranking` })
          .click();
      }
      await next(page, 4);

      await checkMatrixRadio(page, "The product is easy to use Agree");
      await checkMatrixRadio(page, "Support is responsive Neutral");
      await next(page, 5);

      await questionCard(page, 6)
        .getByRole("button", { name: /^Today,/ })
        .click();
      await next(page, 6);

      await questionCard(page, 7)
        .locator("input[type=file]")
        .setInputFiles({
          name: "file.doc",
          mimeType: "application/msword",
          buffer: Buffer.from("this is test"),
        });
      await expect(questionCard(page, 7).getByText("Uploading…")).toBeHidden();
      await next(page, 7);

      // Picture choices without alt text are named by position, never by file name.
      await questionCard(page, 8).getByRole("img", { name: "Option 2" }).click();
      await next(page, 8);

      await next(page, 9);

      await questionCard(page, 10).getByText("9", { exact: true }).click();
      await next(page, 10);

      await questionCard(page, 11).getByLabel("I agree to the terms").check();
      await next(page, 11);

      await questionCard(page, 12).getByLabel("Address Line 1").fill("Main Street 1");
      await questionCard(page, 12).getByLabel("City").fill("Berlin");
      await questionCard(page, 12).getByLabel("Zip").fill("10115");
      await next(page, 12);

      await questionCard(page, 13).getByLabel("First Name").fill("Ada");
      await questionCard(page, 13).getByLabel("Email").fill("ada@example.com");
      await next(page, 13, "Finish");

      await expect(page.getByRole("heading", { name: SEEDED_ENDING_HEADLINE })).toBeVisible();
    });

    await test.step("the response holds every answer", async () => {
      await expect
        .poll(() => prisma.response.findFirst({ where: { surveyId }, select: { finished: true } }))
        .toEqual({ finished: true });
      const { data } = await prisma.response.findFirstOrThrow({
        where: { surveyId },
        select: { data: true },
      });
      expect(data).toMatchObject({
        [idOf.openText]: "Every type answer",
        [idOf.multipleChoiceSingle]: "Pro",
        [idOf.multipleChoiceMulti]: ["Surveys", "Integrations"],
        [idOf.rating]: 4,
        [idOf.ranking]: ["Reliability", "Speed", "Support"],
        [idOf.matrix]: { "The product is easy to use": "Agree", "Support is responsive": "Neutral" },
        [idOf.date]: expect.any(String),
        [idOf.fileUpload]: [expect.any(String)],
        [idOf.pictureSelection]: [picture.choices[1].id],
        [idOf.nps]: 9,
        [idOf.consent]: "accepted",
        [idOf.address]: expect.arrayContaining(["Main Street 1", "Berlin", "10115"]),
        [idOf.contactInfo]: expect.arrayContaining(["Ada", "ada@example.com"]),
      });
    });

    await test.step("the summary counts the response and shows its answers", async () => {
      await user.login();
      await page.goto(`/workspaces/${user.workspaceId}/surveys/${surveyId}/summary`);
      await expect(page.getByRole("button", { name: "Completed 100%" })).toBeVisible();
      await expect(page.getByText("1 response", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("Every type answer").first()).toBeVisible();
      await expect(page.getByText("Integrations").first()).toBeVisible();
    });
  });
});

const GERMAN = {
  welcomeHeadline: "Willkommen zu unserer Umfrage!",
  welcomeSubheader: "Es dauert nur eine Minute.",
  headline: "Welchen Tarif nutzen Sie?",
  subheader: "Wählen Sie den Tarif, den Sie heute nutzen.",
  choices: ["Kostenlos", "Geschäftlich"],
};
const ENGLISH_WELCOME_HEADLINE = "Welcome!";
const de = (english: string, german: string) => ({ default: english, "de-DE": german });

/** A link survey in English (default) and German, with every text on its cards translated. */
const seedTwoLanguageSurvey = async (users: Fixtures["users"]) => {
  const user = await users.create({ skipSurveySeed: true });
  const workspaceId = user.workspaceId;
  if (!workspaceId) throw new Error("users.create() did not return a workspaceId");
  const questionId = createId();
  const { id: surveyId } = await seedPublishedSurvey({
    workspaceId,
    userId: user.id,
    elements: [
      {
        id: questionId,
        type: "multipleChoiceSingle",
        headline: de("Which plan are you on?", GERMAN.headline),
        subheader: de("Pick the plan you use today.", GERMAN.subheader),
        required: true,
        choices: [
          { id: createId(), label: de("Free", GERMAN.choices[0]) },
          { id: createId(), label: de("Business", GERMAN.choices[1]) },
        ],
      },
    ] as unknown as TLegacyQuestions,
    endings: [{ id: createId(), type: "endScreen", headline: de("Thanks!", "Danke!") }],
    data: {
      welcomeCard: {
        enabled: true,
        headline: de(ENGLISH_WELCOME_HEADLINE, GERMAN.welcomeHeadline),
        subheader: de("It only takes a minute.", GERMAN.welcomeSubheader),
        timeToFinish: false,
        showResponseCount: false,
      },
    },
  });
  const [english, german] = await Promise.all(
    ["en-US", "de-DE"].map((code) => prisma.language.create({ data: { code, workspaceId } }))
  );
  await prisma.surveyLanguage.createMany({
    data: [
      { surveyId, languageId: english.id, default: true, enabled: true },
      { surveyId, languageId: german.id, default: false, enabled: true },
    ],
  });
  return { surveyId, questionId };
};

test.describe("Responding in a second language", () => {
  test("?lang= renders every text of a card in German, and the response records the language", async ({
    page,
    users,
  }) => {
    const { surveyId, questionId } = await seedTwoLanguageSurvey(users);
    await page.goto(`/s/${surveyId}?lang=de-DE`);

    await test.step("the welcome card is German", async () => {
      const welcome = questionCard(page, -1);
      await expect(welcome.getByRole("heading", { name: GERMAN.welcomeHeadline })).toBeVisible();
      await expect(welcome.getByText(GERMAN.welcomeSubheader)).toBeVisible();
      await welcome.getByRole("button", { name: "Weiter", exact: true }).click();
    });

    await test.step("the question card is German: headline, description, choices and button", async () => {
      const card = questionCard(page, 0);
      await expect(card.getByRole("heading", { name: GERMAN.headline })).toBeVisible();
      await expect(card.getByText(GERMAN.subheader)).toBeVisible();
      await expect(card.getByRole("radio")).toHaveCount(2);
      for (const choice of GERMAN.choices) {
        await expect(card.getByRole("radio", { name: choice })).toBeVisible();
      }
      await expect(card.getByRole("button", { name: "Fertig", exact: true })).toBeVisible();
      await expect(card.getByText(/Which plan|Free|Business/)).toHaveCount(0);

      await card.locator("label").filter({ hasText: GERMAN.choices[1] }).click();
      await card.getByRole("button", { name: "Fertig", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Danke!" })).toBeVisible();
    });

    await test.step("the response stores the answer and the language", async () => {
      await expect
        .poll(() =>
          prisma.response.findFirst({ where: { surveyId }, select: { language: true, data: true } })
        )
        .toEqual({ language: "de-DE", data: { [questionId]: GERMAN.choices[1] } });
    });
  });

  test("the browser language picks the survey language only while auto-select is on", async ({
    browser,
    users,
    baseURL,
  }) => {
    const { surveyId } = await seedTwoLanguageSurvey(users);
    await prisma.survey.update({ where: { id: surveyId }, data: { autoSelectLanguage: true } });

    // The runner's default `locale` ("en-US") overrides an Accept-Language in extraHTTPHeaders, so
    // clear it for the header to reach the server as written.
    const germanBrowser = await browser.newContext({
      baseURL,
      locale: undefined,
      extraHTTPHeaders: { "Accept-Language": "de-DE,de;q=0.9,en;q=0.8" },
    });
    try {
      const respondent = await germanBrowser.newPage();
      const welcome = questionCard(respondent, -1);
      await respondent.goto(`/s/${surveyId}`);
      await expect(welcome.getByRole("heading", { name: GERMAN.welcomeHeadline })).toBeVisible();

      // With the setting off, the same German browser gets the default (English) language.
      await prisma.survey.update({ where: { id: surveyId }, data: { autoSelectLanguage: false } });
      await respondent.reload();
      await expect(welcome.getByRole("heading", { name: ENGLISH_WELCOME_HEADLINE })).toBeVisible();
    } finally {
      await germanBrowser.close();
    }
  });
});

/**
 * A link survey whose logic adds up a score and spells out a secret as it is answered, and jumps over
 * a card. Seeded as stored blocks: building logic in the editor is the authoring test's subject.
 *
 * Answered as the test does, the score is 1 (assign) + 1 (single-select) + 14 then × 2 (NPS) = 32,
 * and the secret reads "This is a secret message".
 */
const seedLogicSurvey = async (workspaceId: string, userId: string) => {
  const id = {
    openText: createId(),
    single: createId(),
    choiceA: createId(),
    choiceB: createId(),
    skipped: createId(),
    nps: createId(),
    consent: createId(),
    npsBlock: createId(),
    score: createId(),
    secret: createId(),
  };
  const element = (operand: string) => ({ type: "element", value: operand, meta: { type: "element" } });
  const set = (variableId: string, operator: string, value: string | number) => ({
    id: createId(),
    objective: "calculate",
    variableId,
    operator,
    value: { type: "static", value },
  });
  const when = (connector: "and" | "or", conditions: unknown[]) => ({
    id: createId(),
    connector,
    conditions,
  });
  const condition = (leftOperand: string, operator: string, rightOperand?: unknown) => ({
    id: createId(),
    leftOperand: element(leftOperand),
    operator,
    ...(rightOperand !== undefined && { rightOperand: { type: "static", value: rightOperand } }),
  });
  const headline = (text: string) => ({ default: text });

  const blocks = [
    {
      id: createId(),
      name: "Block 1",
      elements: [
        {
          id: id.openText,
          type: "openText",
          headline: headline("What is on your mind?"),
          required: true,
          inputType: "text",
          charLimit: { enabled: false },
        },
      ],
      logic: [
        {
          id: createId(),
          conditions: when("and", [condition(id.openText, "isSubmitted")]),
          actions: [
            set(id.score, "assign", 1),
            { id: createId(), objective: "requireAnswer", target: id.single },
            set(id.secret, "assign", "This "),
          ],
        },
      ],
    },
    {
      id: createId(),
      name: "Block 2",
      elements: [
        {
          id: id.single,
          type: "multipleChoiceSingle",
          headline: headline("Pick one"),
          required: false,
          choices: [
            { id: id.choiceA, label: headline("Choice A") },
            { id: id.choiceB, label: headline("Choice B") },
          ],
        },
      ],
      logic: [
        {
          id: createId(),
          conditions: when("and", [condition(id.single, "equalsOneOf", [id.choiceA, id.choiceB])]),
          actions: [set(id.score, "add", 1), set(id.secret, "concat", "is ")],
        },
        {
          id: createId(),
          conditions: when("and", [condition(id.single, "equals", id.choiceA)]),
          actions: [{ id: createId(), objective: "jumpToBlock", target: id.npsBlock }],
        },
      ],
    },
    {
      id: createId(),
      name: "Block 3",
      elements: [
        {
          id: id.skipped,
          type: "openText",
          headline: headline("This card is jumped over"),
          required: true,
          inputType: "text",
          charLimit: { enabled: false },
        },
      ],
    },
    {
      id: id.npsBlock,
      name: "Block 4",
      elements: [
        {
          id: id.nps,
          type: "nps",
          headline: headline("How likely are you to recommend us?"),
          required: true,
        },
      ],
      logic: [
        {
          id: createId(),
          conditions: when("and", [
            condition(id.nps, "isGreaterThan", 2),
            condition(id.nps, "isLessThan", 8),
            when("or", [condition(id.skipped, "isSubmitted"), condition(id.openText, "isSubmitted")]),
          ]),
          actions: [
            set(id.score, "add", 14),
            set(id.score, "multiply", 2),
            set(id.secret, "concat", "a secret "),
          ],
        },
      ],
    },
    {
      id: createId(),
      name: "Block 5",
      elements: [
        {
          id: id.consent,
          type: "consent",
          headline: headline("Terms"),
          label: headline("I agree"),
          required: false,
        },
      ],
      logic: [
        {
          id: createId(),
          conditions: when("and", [condition(id.consent, "isAccepted")]),
          actions: [set(id.secret, "concat", "message")],
        },
      ],
    },
  ];

  const { id: surveyId } = await seedPublishedSurvey({
    workspaceId,
    userId,
    elements: "none",
    endings: [{ id: createId(), type: "endScreen", headline: i18nValue(SEEDED_ENDING_HEADLINE) }],
    data: {
      blocks: blocks as unknown as Prisma.InputJsonValue[],
      variables: [
        { id: id.score, name: "score", type: "number", value: 0 },
        { id: id.secret, name: "secret", type: "text", value: "" },
      ],
    },
  });
  // The calculated fields as the editor declares them: one row each, stored under the variable's id.
  for (const [order, field] of [
    { name: "score", dataType: "number" as const, storageKey: id.score },
    { name: "secret", dataType: "string" as const, storageKey: id.secret },
  ].entries()) {
    const embeddedData = await prisma.embeddedData.create({
      data: { name: field.name, source: "computed", dataType: field.dataType, workspaceId, surveyId },
    });
    await prisma.surveyEmbeddedData.create({
      data: { storageKey: field.storageKey, order, surveyId, workspaceId, embeddedDataId: embeddedData.id },
    });
  }
  return { surveyId, id };
};

test.describe("Responding to a survey with logic", () => {
  test("calculations and a jump run as the respondent answers, and the responses table shows the result", async ({
    page,
    users,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
    const { surveyId, id } = await seedLogicSurvey(user.workspaceId, user.id);

    await test.step("answer, jumping over the third card", async () => {
      await page.goto(`/s/${surveyId}`);
      await questionCard(page, 0).getByRole("textbox").fill("Open Text answer");
      await next(page, 0);

      // Not required on its own: the first card's logic requires it, so an empty submit stays here.
      await next(page, 1);
      await expect(questionCard(page, 1).getByRole("radiogroup")).toHaveAttribute("aria-invalid", "true");
      await questionCard(page, 1).locator("label").filter({ hasText: "Choice A" }).click();
      await next(page, 1);

      await expect(page.getByRole("heading", { name: "How likely are you to recommend us?" })).toBeVisible();
      await expect(page.getByText("This card is jumped over")).toBeHidden();
      await questionCard(page, 3).getByText("5", { exact: true }).click();
      await next(page, 3);

      await questionCard(page, 4).getByLabel("I agree").check();
      await next(page, 4, "Finish");
      await expect(page.getByRole("heading", { name: SEEDED_ENDING_HEADLINE })).toBeVisible();
    });

    await test.step("the response stores the calculated fields, and nothing for the jumped card", async () => {
      await expect
        .poll(() =>
          prisma.response.findFirst({ where: { surveyId }, select: { finished: true, variables: true } })
        )
        .toEqual({ finished: true, variables: { [id.score]: 32, [id.secret]: "This is a secret message" } });
      const { data } = await prisma.response.findFirstOrThrow({
        where: { surveyId },
        select: { data: true },
      });
      expect(Object.keys(data as object)).not.toContain(id.skipped);
    });

    await test.step("the responses table shows the score and the secret", async () => {
      await user.login();
      await page.goto(`/workspaces/${user.workspaceId}/surveys/${surveyId}/responses`);
      const responseTable = page.getByTestId("response-table").locator("table");
      await expect(responseTable.getByRole("columnheader", { name: /^score$/i })).toBeVisible();
      await expect(responseTable.getByRole("cell").filter({ hasText: /^32/ })).toBeVisible();
      await expect(
        responseTable.getByRole("cell").filter({ hasText: /This is a secret message/ })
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
      data: { blocks: [block] as unknown as Prisma.InputJsonValue[] },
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
  const endings = [{ id: createId(), type: "endScreen", headline: { default: "Thank you!" } }];

  const survey = await seedPublishedSurvey({
    workspaceId,
    userId,
    name: "Overlapping uploads",
    elements: "none",
    data: {
      blocks: [block] as unknown as Prisma.InputJsonValue[],
      endings: endings as unknown as Prisma.InputJsonValue[],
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

    await test.step("a survey with no errors shows no badge", async () => {
      await expect(headline).toBeVisible();
      await expect(badge).toBeHidden();
    });

    await test.step("an emptied question headline stops the publish and the badge counts it", async () => {
      await headline.fill("");
      // The live preview re-renders after the edit, and may move focus to its own first control when it is
      // done. Waiting for it to show the empty headline settles that before anything below is clicked, and
      // the editor reads the survey as it was when the edit settled.
      await expect(
        page.getByTestId("fb__surveys__auto-close-wrapper-test").getByText("What would you like to know?")
      ).toBeHidden();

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

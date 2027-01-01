import { createId } from "@paralleldrive/cuid2";
import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { type TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { type TSurveyEnding } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { surveys } from "@/playwright/utils/mock";
import { test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import { clickUntilVisible } from "./utils/click-until";
import * as helper from "./utils/helper";
import { createSurvey, createSurveyFromScratch, createSurveyWithLogic } from "./utils/helper";
import { seedPublishedSurvey, seedResponse } from "./utils/seed";
import { localIsoDate, requireWorkspaceId } from "./utils/survey-fixtures";
import { LOGIC_SURVEY, seedLogicSurvey } from "./utils/survey-logic-seed";

// Uploads in the editor and on the survey link are answered by this mock, so no test here needs the
// workspace's real file storage.
test.beforeEach(async ({ page }) => {
  await helper.mockStorageUploads(page);
});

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

const labelsOf = (items: unknown): string[] =>
  (items as { label: TStoredI18n }[]).map((item) => plain(item.label.default));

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

    await test.step("add German and translate the survey into it", async () => {
      await page.getByText("Language").click();
      // A survey without a default language asks for one first.
      const addLanguage = page.getByRole("button", { name: "Add language" });
      const defaultLanguage = page.getByRole("combobox", { name: "Default language" });
      await expect(addLanguage.or(defaultLanguage)).toBeVisible();
      if (await defaultLanguage.isVisible()) {
        await defaultLanguage.click();
        await page.getByRole("option", { name: /^English/ }).click();
      }
      await addLanguage.click();
      await page.getByRole("menuitem", { name: /^German/ }).click();

      // Adding only adds the row; clicking it opens the texts.
      const germanRow = page.getByRole("row", { name: /German/ });
      await expect(germanRow.getByRole("switch")).toBeChecked();
      const missing = germanRow.getByText(/^\d+ missing$/);
      await expect(missing).toBeVisible();
      const missingBefore = await missing.innerText();
      await expect(page.getByRole("dialog")).toBeHidden();
      await germanRow.getByText("German").click();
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
      // Every edit is already in the draft, so Escape keeps them; one Undo takes the whole session back.
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toBeHidden();
      await expect(germanRow.getByRole("button")).toBeFocused();
      await expect(germanRow.getByText("Complete")).toBeVisible();
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(missing).toHaveText(missingBefore);
      // The step holds more than the author sees, so a toast says what went and offers it back.
      const undone = page.getByRole("status").filter({ hasText: /^Undid: \d+ German translations/ });
      await undone.getByRole("button", { name: "Redo" }).click();
      await expect(germanRow.getByText("Complete")).toBeVisible();
    });

    // ENG-8354: a published link survey lands on its Distributions tab, whose Survey link is its address.
    await test.step("publish it as a link survey and copy its Survey link", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.locator("#howToSendCardTrigger").click();
      await page.locator("#howToSendCardOption-link").click();
      await helper.publishSurvey(page);
      await expect(page).toHaveURL(new RegExp(`/surveys/${surveyId}/distributions(\\?.*)?$`));

      await page.getByRole("button", { name: "Copy link" }).click();
      await expect(page.getByText("Copied to clipboard")).toBeVisible();
      const surveyUrl = new URL((await page.evaluate("navigator.clipboard.readText()")) as string);
      expect(surveyUrl.pathname).toBe(`/s/${surveyId}`);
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

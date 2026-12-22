import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { surveys } from "@/playwright/utils/mock";
import { test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import { createSurveyWithLogic, mockStorageUploads } from "./utils/helper";
import {
  type TStoredBlock,
  type TStoredCondition,
  type TStoredGroup,
  type TStoredI18n,
  localIsoDate,
  plain,
  requireWorkspaceId,
} from "./utils/survey-fixtures";
import { LOGIC_SURVEY, seedLogicSurvey } from "./utils/survey-logic-seed";

// Uploads in the editor and on the survey link are answered by this mock, so no test here needs the
// workspace's real file storage.
test.beforeEach(async ({ page }) => {
  await mockStorageUploads(page);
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

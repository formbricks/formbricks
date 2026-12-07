import { Page } from "playwright";
import { CreateSurveyWithLogicParams } from "@/playwright/utils/mock";
import {
  addFlowRule,
  selectConditionLeftOperand,
  setConditionDate,
  setExpressionMode,
} from "@/playwright/utils/survey-logic-editor";

/** Turns the current rule's action `idx` into a one-step Set value of `field`. */
const setValue = async (page: Page, idx: number, field: string, operator: string, value: string) => {
  await page.locator(`#action-${idx}-objective`).first().click();
  await page.getByRole("option", { name: "Set value", exact: true }).click();
  // Every Set value here uses the one-step operators, to keep covering one-step calculations.
  await setExpressionMode(page, idx, false);
  await page.locator(`#action-${idx}-variableId`).first().click();
  await page.getByRole("option", { name: field }).click();
  await page.locator(`#action-${idx}-operator`).first().click();
  await page.getByRole("option", { name: operator, exact: true }).click();
  await page.locator(`#action-${idx}-value-input`).first().fill(value);
};

const addActionBelow = async (page: Page, idx: number) => {
  await page.locator(`#actions-${idx}-dropdown`).first().click();
  await page.getByRole("menuitem", { name: "Add action below" }).click();
};

const requireAnswer = async (page: Page, idx: number, question: string) => {
  await page.locator(`#action-${idx}-objective`).click();
  await page.getByRole("option", { name: "Require answer" }).click();
  await page.locator(`#action-${idx}-target`).click();
  await page.getByRole("option", { name: question }).click();
};

const addConditionBelow = async (page: Page, conditionId: string) => {
  await page.locator(`#${conditionId}-dropdown`).click();
  await page.getByRole("menuitem", { name: "Add condition below" }).click();
};

// Exact only for the one-character operators: "=" is part of ">=" and "<=".
const setOperator = async (page: Page, conditionId: string, operator: string) => {
  await page.locator(`#${conditionId}-conditionOperator`).first().click();
  await page.getByRole("option", { name: operator, exact: operator.length === 1 }).click();
};

/**
 * On the Flow tab, one rule per block, each using what the rule editor offers for its question:
 *
 * 1. Open text is submitted → score = 1, require the single select, secret = "This ".
 * 2. Single select equals one of both options → jump to the matrix, score + 1, secret + "is ".
 * 3. Rating ≥ 3 → score + 1, secret + "a secret ".
 * 4. Any matrix row completely submitted → score + 1, secret + "tests", require the CTA.
 * 5. CTA is not clicked, or (CTA is clicked and secret contains "test") → score + 1.
 * 6. Date equals today → score + 1, score × 2.
 */
export const addLogicRules = async (page: Page, params: CreateSurveyWithLogicParams) => {
  // Adding logic to blocks, on the Flow tab (ENG-6929): one "Add logic" per block, each opening its new rule.
  await page.getByRole("button", { name: "Flow", exact: true }).click();

  // Block 1 (Open Text Question)
  await addFlowRule(page, 1);
  await selectConditionLeftOperand(page, "condition-0-0-conditionValue", params.openTextQuestion.question);
  await setOperator(page, "condition-0-0", "is submitted");
  await setValue(page, 0, "score", "Assign", "1");
  await addActionBelow(page, 0);
  await requireAnswer(page, 1, params.singleSelectQuestion.question);
  await addActionBelow(page, 1);
  await setValue(page, 2, "secret", "Assign", "This ");

  // Block 2 (Single Select Question): the rule keeps its "Jump to", to the matrix, and gains two actions.
  await addFlowRule(page, 2);
  await selectConditionLeftOperand(
    page,
    "condition-0-0-conditionValue",
    params.singleSelectQuestion.question
  );
  await setOperator(page, "condition-0-0", "Equals one of");
  await page.locator("#condition-0-0-conditionMatchValue").first().click();
  await page.getByRole("option", { name: params.singleSelectQuestion.options[0] }).click();
  await page.getByRole("option", { name: params.singleSelectQuestion.options[1] }).click();
  // Escape closes the multi-select list; a click on the page centre can land inside the open list.
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-testid="dropdown-menu-content"]', { state: "hidden", timeout: 3000 });
  await page.locator("#action-0-target").click();
  // Jump targets are listed by block name; the matrix is the fourth block.
  await page.getByRole("option", { name: "Block 4", exact: true }).click();
  await addActionBelow(page, 0);
  await setValue(page, 1, "score", "Add", "1");
  await addActionBelow(page, 1);
  await setValue(page, 2, "secret", "Append", "is ");

  // Block 3 (Rating Question): a number scale's operators offer its points.
  await addFlowRule(page, 3);
  await selectConditionLeftOperand(page, "condition-0-0-conditionValue", params.ratingQuestion.question);
  await setOperator(page, "condition-0-0", ">=");
  await page.locator("#condition-0-0-conditionMatchValue").click();
  await page.getByRole("option", { name: "3" }).click();
  await setValue(page, 0, "score", "Add", "1");
  await addActionBelow(page, 0);
  await setValue(page, 1, "secret", "Append", "a secret ");

  // Block 4 (Matrix Question)
  await addFlowRule(page, 4);
  await page.locator("#condition-0-0-conditionValue").first().click();
  await page.getByTestId("dropdown-menu-content").getByText(params.matrix.question).click();
  // The whole matrix, named like a row since ENG-6934: "Any row (q4 · Matrix Question)".
  await page.getByRole("menuitem", { name: /^Any row \(/ }).click();
  await page.getByText("Is partially submitted", { exact: true }).click();
  await page.getByText("Is completely submitted", { exact: true }).click();
  await setValue(page, 0, "score", "Add", "1");
  await addActionBelow(page, 0);
  await setValue(page, 1, "secret", "Append", "tests");
  await addActionBelow(page, 1);
  await requireAnswer(page, 2, params.ctaQuestion.question);

  // Block 5 (CTA Question): "or", and a nested group whose second condition reads a computed field.
  await addFlowRule(page, 5);
  await selectConditionLeftOperand(page, "condition-0-0-conditionValue", params.ctaQuestion.question);
  await setOperator(page, "condition-0-0", "is not clicked");
  await addConditionBelow(page, "condition-0-0");
  await page.getByRole("combobox", { name: "Combine conditions with" }).first().click();
  await page.getByRole("option", { name: "or", exact: true }).click();
  await page.locator("#condition-0-1-dropdown").click();
  await page.getByRole("menuitem", { name: "Create group" }).click();
  await selectConditionLeftOperand(page, "condition-1-0-conditionValue", params.ctaQuestion.question);
  await addConditionBelow(page, "condition-1-0");
  await selectConditionLeftOperand(page, "condition-1-1-conditionValue", "secret");
  await setOperator(page, "condition-1-1", "contains");
  await page.getByPlaceholder("Value").fill("test");
  await setValue(page, 0, "score", "Add", "1");

  // Block 6 (Date Question): a day picked from the calendar.
  await addFlowRule(page, 6);
  await selectConditionLeftOperand(page, "condition-0-0-conditionValue", params.date.question);
  await setConditionDate(page, "condition-0-0-conditionMatchValue", new Date());
  await setValue(page, 0, "score", "Add", "1");
  await addActionBelow(page, 0);
  await setValue(page, 1, "score", "Multiply", "2");
};

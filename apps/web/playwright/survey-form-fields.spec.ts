import { createId } from "@paralleldrive/cuid2";
import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import { hasWorkflowsLicense } from "./utils/license";
import {
  CARD_TIMEOUT,
  DB_TIMEOUT,
  SUBMIT_TIMEOUT,
  advanceButton,
  createSurveyOwner,
} from "./utils/link-survey";
import { waitForEmailLink } from "./utils/mailbox";
import { SAME_ORIGIN_HEADERS } from "./utils/same-origin";
import { type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";
import { openSeededSurveyInEditor } from "./utils/seeded-editor";
import { createSurveyFromScratch } from "./utils/survey-creation";
import { addElement, fillRichTextEditor } from "./utils/survey-editor";
import { publishSurvey } from "./utils/survey-publish";

/**
 * The Form fields question from end to end (PRO-289): an author builds the form in the editor and
 * publishes it, a respondent is held back per field, and each field's answer is then used on its own by a
 * follow-up and by a workflow. The parts (exports, filters, recall, the APIs) have their own tests; this
 * proves that one stored answer works through all of them.
 */

const FORM_HEADLINE = "Tell us about your organization";

const storedAnswer = async (surveyId: string, elementId: string): Promise<unknown> => {
  const response = await prisma.response.findFirst({ where: { surveyId, finished: true } });
  return (response?.data as Record<string, unknown> | undefined)?.[elementId];
};

const pickInputType = async (page: Page, field: string, type: string) => {
  await page.getByRole("combobox", { name: `Input type of “${field}”` }).click();
  await page.getByRole("option", { name: type, exact: true }).click();
};

test.describe("Form fields question", () => {
  test("an author builds a form, and a respondent fills it field by field", async ({ page, users }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    await user.login();
    await gotoSurveyList(page, workspaceId);
    const surveyId = await createSurveyFromScratch(page);

    await test.step("a new form starts with two fields, and takes a third", async () => {
      await addElement(page, "Form fields");
      await fillRichTextEditor(page, "Question*", FORM_HEADLINE);
      const labels = page.locator('input[id^="field-"][id$="-label"]');
      await expect(labels).toHaveCount(2);

      await page.getByRole("button", { name: "Add field" }).click();
      await expect(labels).toHaveCount(3);
      // Each label is on the row's own controls once it reached the survey, so the next edit starts from it.
      for (const [index, name] of ["Organization name", "Billing email", "Website"].entries()) {
        await labels.nth(index).fill(name);
        await expect(page.getByRole("switch", { name: `“${name}” is required` })).toBeVisible();
      }
    });

    await test.step("types and Required are set per field", async () => {
      await pickInputType(page, "Billing email", "Email");
      await pickInputType(page, "Website", "URL");
      await page.getByRole("switch", { name: "“Billing email” is required" }).click();
      await publishSurvey(page);
    });

    const survey = await prisma.survey.findUniqueOrThrow({ where: { id: surveyId } });
    const elements = (
      survey.blocks as { elements: { id: string; type: string; fields?: { id: string }[] }[] }[]
    ).flatMap((block) => block.elements);
    const form = elements.find((element) => element.type === "formFields");
    if (!form?.fields) throw new Error("The published survey has no Form fields question");
    const [organization, email] = form.fields;

    await page.goto(`/s/${surveyId}`);
    const card = page.locator("#questionCard-1");

    await test.step("only the filled fields are stored", async () => {
      await page.locator("#questionCard-0").getByRole("textbox").fill("Hello", { timeout: CARD_TIMEOUT });
      await advanceButton(page).click();
      await card.getByLabel("Organization name").fill("Acme");
      await card.getByLabel("Billing email").fill("ada@example.com");
      await advanceButton(page).click();
      await expect
        .poll(() => storedAnswer(surveyId, form.id), { timeout: SUBMIT_TIMEOUT })
        .toEqual({ [organization.id]: "Acme", [email.id]: "ada@example.com" });
    });

    await test.step("the Summary shows each value next to its field label", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/summary`);
      await expect(page.getByText("Organization name").first()).toBeVisible({ timeout: SUBMIT_TIMEOUT });
      await expect(page.getByText("Acme").first()).toBeVisible();
      await expect(page.getByText("ada@example.com").first()).toBeVisible();
    });
  });

  test("a logic condition's field menu stays open while the pointer moves to a field", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    await user.login();
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      name: "Organization sign-up",
      status: "draft",
      elements: [
        {
          id: "account",
          type: "formFields",
          headline: { default: FORM_HEADLINE },
          required: false,
          fields: [
            { id: "org", label: { default: "Organization name" }, required: false, inputType: "text" },
            { id: "site", label: { default: "Website" }, required: false, inputType: "url" },
          ],
        },
      ] as unknown as TLegacyQuestions,
    });
    const survey = await prisma.survey.findUniqueOrThrow({ where: { id: surveyId } });
    const [block, ...otherBlocks] = survey.blocks as object[];
    const [ending] = survey.endings as { id: string }[];
    const condition = {
      id: createId(),
      leftOperand: { type: "element", value: "account" },
      operator: "isSubmitted",
    };
    const logic = [
      {
        id: createId(),
        conditions: { id: createId(), connector: "and", conditions: [condition] },
        actions: [{ id: createId(), objective: "jumpToBlock", target: ending.id }],
      },
    ];
    await prisma.survey.update({
      where: { id: surveyId },
      data: { blocks: [{ ...block, logic }, ...otherBlocks] },
    });

    await openSeededSurveyInEditor(page, { workspaceId, surveyId });
    await page.getByRole("button", { name: "Flow", exact: true }).click();
    await page.getByRole("button", { name: "Expand", exact: true }).click();
    await page
      .getByText(/is submitted/i)
      .first()
      .click();
    const picker = page.locator("#condition-0-0-conditionValue");
    await picker.click();

    const row = page.getByTestId("dropdown-menu-content").locator('[aria-haspopup="menu"]').first();
    const website = page.getByRole("menuitem", { name: /^Website/ });
    await row.hover({ position: { x: 20, y: 10 } });
    await expect(website).toBeVisible();

    // Along the row, then across into the submenu, in small steps like a hand does it.
    const moveToWebsite = async () => {
      const rowBox = await row.boundingBox();
      const fieldBox = await website.boundingBox();
      if (!rowBox || !fieldBox) throw new Error("The field menu is not on screen");
      await page.mouse.move(rowBox.x + rowBox.width - 8, rowBox.y + rowBox.height / 2, { steps: 15 });
      await page.mouse.move(fieldBox.x + 40, fieldBox.y + fieldBox.height / 2, { steps: 10 });
    };
    await moveToWebsite();
    await expect(row).toHaveAttribute("data-state", "open");

    // Moving on to another option closes it again, and coming back opens it.
    await page.getByRole("option", { name: "Source", exact: true }).hover();
    await expect(website).toBeHidden();
    await row.hover({ position: { x: 20, y: 10 } });
    await expect(website).toBeVisible();
    await moveToWebsite();
    await page.mouse.down();
    await page.mouse.up();
    await expect(picker).toContainText("Website");
  });

  test("a follow-up and a workflow each email the address given in one field", async ({ page, users }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    await user.login();
    expect(await hasWorkflowsLicense(page.request, workspaceId), "the license includes Workflows").toBe(true);

    const recipient = `form-fields-${createId()}@example.com`;
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      name: "Organization sign-up",
      elements: [
        {
          id: "account",
          type: "formFields",
          headline: { default: FORM_HEADLINE },
          required: true,
          fields: [
            { id: "mail", label: { default: "Billing email" }, required: true, inputType: "email" },
            { id: "seats", label: { default: "Number of seats" }, required: false, inputType: "number" },
          ],
        },
      ] as unknown as TLegacyQuestions,
    });

    await test.step("the follow-up and the workflow both point at the Billing email field", async () => {
      await prisma.surveyFollowUp.create({
        data: {
          surveyId,
          name: "Welcome",
          trigger: { type: "response", properties: null },
          action: {
            type: "send-email",
            properties: {
              to: "account.mail",
              from: "noreply@example.com",
              replyTo: ["noreply@example.com"],
              subject: "Welcome",
              body: '<p><a href="https://example.com/from-follow-up">Start</a></p>',
              attachResponseData: false,
            },
          },
        },
      });

      const created = await page.request.post("/api/v3/workflows", {
        headers: SAME_ORIGIN_HEADERS,
        data: {
          workspaceId,
          name: "Large accounts",
          definition: {
            schemaVersion: 1,
            trigger: {
              id: "trigger",
              type: "trigger",
              triggerType: "response.completed",
              config: { surveyId, endingCardIds: [] },
            },
            nodes: [
              {
                id: "size",
                type: "if_else",
                label: "Large account?",
                config: {
                  condition: {
                    id: "group",
                    connector: "and",
                    conditions: [
                      {
                        id: "seats",
                        left: { path: "response.account.seats" },
                        operator: "isGreaterThan",
                        right: 100,
                      },
                    ],
                  },
                },
              },
              {
                id: "mail",
                type: "action",
                actionType: "send_email",
                label: "Write to the billing contact",
                config: {
                  to: "account.mail",
                  from: "noreply@example.com",
                  replyTo: [],
                  subject: "Your onboarding",
                  body: '<p><a href="https://example.com/from-workflow">Book a call</a></p>',
                  attachResponseData: false,
                },
              },
            ],
            edges: [
              { id: "trigger-to-size", source: "trigger", target: "size" },
              { id: "size-then-mail", source: "size", target: "mail", sourceHandle: "then" },
            ],
            entryNodeId: "trigger",
          },
        },
      });
      expect(created.status(), await created.text()).toBe(201);
      const { data } = (await created.json()) as { data: { id: string } };

      await page.goto(`/workspaces/${workspaceId}/workflows/${data.id}`);
      await page.getByRole("button", { name: "Draft" }).click();
      await page.getByRole("menuitem", { name: "Enable" }).click();
      await expect(page.getByRole("button", { name: "Enabled" })).toBeVisible();
    });

    await test.step("a respondent completes the form", async () => {
      await page.goto(`/s/${surveyId}`);
      const card = page.locator("#questionCard-0");
      await card.getByLabel("Billing email").fill(recipient, { timeout: CARD_TIMEOUT });
      // A number field takes no letters: an "e" would stay visible while the field counts as empty.
      await card.getByLabel("Number of seats").pressSequentially("2e50");
      await expect(card.getByLabel("Number of seats")).toHaveValue("250");
      await advanceButton(page).click();
      await expect
        .poll(() => storedAnswer(surveyId, "account"), { timeout: DB_TIMEOUT })
        .toEqual({ mail: recipient, seats: "250" });
    });

    await test.step("both emails reach the address from the field", async () => {
      await waitForEmailLink(recipient, /from-follow-up/);
      await waitForEmailLink(recipient, /from-workflow/);
    });
  });
});

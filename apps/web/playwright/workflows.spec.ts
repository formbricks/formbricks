import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { hasWorkflowsLicense } from "./utils/license";
import { SAME_ORIGIN_HEADERS } from "./utils/same-origin";
import { seedPublishedSurvey } from "./utils/seed";

/**
 * The Workflows journey (ENG-7183): the one place the editor, a Test run's fake effects, the Webhook
 * Secret URL, the run queue and the runs list meet. A Webhook workflow with an If/else is seeded
 * through API v3; in the editor a test payload takes the Then branch and the email "would send"; once
 * enabled, a real call to the Secret URL starts a run that takes the Else branch and shows in the Runs
 * view beside the Test run, where the Live filter keeps it alone.
 *
 * The real call takes the Else branch, where a Create invite step makes a survey invite (ENG-7792): run
 * detail shows its link with the token masked, since a run never keeps an invite's link. The run sends no
 * email: the journey needs no mail server, and the Then branch's email is proven by the Test run.
 *
 * The instance's Enterprise license must include Workflows; the journey checks that first and skips
 * without it.
 */

const WORKFLOW_NAME = "Enterprise sign-ups";
const IF_ELSE_LABEL = "Enterprise customer?";
const EMAIL_LABEL = "Notify the account team";
const INVITE_LABEL = "Invite to the onboarding survey";

const buildDefinition = (teamMemberEmail: string, surveyId: string, distributionId: string) => ({
  schemaVersion: 1,
  trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
  nodes: [
    {
      id: "enterprise-check",
      type: "if_else",
      label: IF_ELSE_LABEL,
      config: {
        condition: {
          id: "group",
          connector: "and",
          conditions: [
            {
              id: "plan-is-enterprise",
              left: { path: "payload.customer.plan" },
              operator: "equals",
              right: "enterprise",
            },
          ],
        },
      },
    },
    {
      id: "notify-team",
      type: "action",
      actionType: "send_email",
      label: EMAIL_LABEL,
      config: {
        // A literal recipient must be able to access the workspace: the workspace's owner is.
        to: teamMemberEmail,
        from: "noreply@example.com",
        replyTo: [],
        subject: "New enterprise sign-up",
        body: "<p>An enterprise customer just signed up.</p>",
        attachResponseData: false,
      },
    },
    {
      id: "invite-starter",
      type: "action",
      actionType: "create_invite",
      label: INVITE_LABEL,
      config: {
        surveyId,
        distributionId,
        externalReference: "#recall:payload.customer.plan/fallback:#",
        linkParameters: [{ key: "lang", value: "de" }],
      },
    },
  ],
  edges: [
    { id: "trigger-to-check", source: "trigger", target: "enterprise-check" },
    { id: "check-then-notify", source: "enterprise-check", target: "notify-team", sourceHandle: "then" },
    { id: "check-else-invite", source: "enterprise-check", target: "invite-starter", sourceHandle: "else" },
  ],
  entryNodeId: "trigger",
});

test.describe("Workflows", () => {
  test("a Webhook workflow's Test run takes its branch, and a call to its Secret URL runs it for real", async ({
    page,
    users,
    request,
  }) => {
    const stamp = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    const email = `workflows-${stamp}@example.com`;
    const user = await users.create({ email, name: `workflows-${stamp}` });
    const { workspaceId } = user;
    if (!workspaceId) throw new Error("Workspace not seeded for the test user");
    await user.login();

    // The journey needs the `workflows` license feature, which CI's Enterprise license grants. Without
    // it the run fails here, naming the cause, rather than skipping or failing on a later step.
    const licensed = await test.step("the instance's license includes Workflows", () =>
      hasWorkflowsLicense(page.request, workspaceId));
    expect(
      licensed,
      "The instance's Enterprise license doesn't include Workflows: GET /api/v3/workflows answered 403 \"Workflows are not enabled for this organization\"."
    ).toBe(true);

    const workflowId = await test.step("seed a Webhook workflow through API v3", async () => {
      const survey = await seedPublishedSurvey({ workspaceId, userId: user.id, name: "Onboarding" });
      // Enabling needs the step's Link; the survey has its Survey link from the start.
      const surveyLink = await prisma.distribution.findFirstOrThrow({
        where: { surveyId: survey.id, isSurveyLink: true },
        select: { id: true },
      });
      const response = await page.request.post("/api/v3/workflows", {
        headers: SAME_ORIGIN_HEADERS,
        data: {
          workspaceId,
          name: WORKFLOW_NAME,
          definition: buildDefinition(email, survey.id, surveyLink.id),
        },
      });
      expect(response.status(), await response.text()).toBe(201);
      const { data } = (await response.json()) as { data: { id: string } };
      return data.id;
    });

    await test.step("Undo restores a deleted If/else and both branches before the run", async () => {
      await page.goto(`/workspaces/${workspaceId}/workflows/${workflowId}`);

      const branch = page.locator("[data-step-card]").filter({ hasText: IF_ELSE_LABEL });
      const deleteStep = page.getByRole("menuitem", { name: "Delete" });
      await clickUntilVisible(branch.getByRole("button", { name: "Step actions" }), deleteStep);
      await deleteStep.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("2 steps on its Then and Else branches");
      await expect(dialog).not.toContainText("This action cannot be undone.");
      await dialog.getByRole("button", { name: "Delete If / Else" }).click();
      await expect(branch).toHaveCount(0);
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(branch).toBeVisible();
    });

    await test.step("a Test run with a pasted expected payload takes the Then branch", async () => {
      // The trigger card on the canvas opens the Webhook trigger panel; its expected payload is what a
      // Test run sends (ADR 0052), and enabling needs one.
      await page.getByText("Starts when its Webhook Secret URL is called").click();
      await page.getByRole("button", { name: "Paste example payload" }).click();
      const expectedPayload = page.getByRole("textbox", { name: "Expected payload, JSON editor" });
      await expectedPayload.fill(JSON.stringify({ customer: { plan: "enterprise" } }));
      // Saved: the icon row's save icon says when, for screen readers as text (the tooltip is hover-only).
      await expect(page.getByText(/^Last saved /)).toBeAttached({ timeout: 15_000 });

      // Test opens the test form in a popover under it, ready to run; "Run test" starts it and the
      // result opens in the Runs view (review point 3).
      await page.getByRole("button", { name: "Test", exact: true }).click();
      const runTest = page.getByRole("button", { name: "Run test" });
      await expect(runTest).toBeFocused();
      await runTest.click();
      await page.waitForURL(`**/workflows/${workflowId}/runs**`);

      // The result shows in the Runs view, on the step whose panel was open (the trigger).
      const runPanel = page.getByTestId("workflow-run-panel");
      await expect(runPanel.getByRole("heading", { name: "Webhook trigger" })).toBeVisible();
      // A click on the empty canvas goes back to the run's summary and its steps.
      await page
        .locator(".react-flow__pane")
        .first()
        .click({ position: { x: 8, y: 8 } });
      await expect(runPanel.getByText("Test runs send no emails", { exact: false })).toBeVisible();
      await expect(runPanel.getByRole("listitem").filter({ hasText: IF_ELSE_LABEL })).toContainText(
        /customer\.plan is .enterprise. \(matched\) → Then/
      );
      await expect(runPanel.getByRole("listitem").filter({ hasText: EMAIL_LABEL })).toContainText(
        "Would send"
      );
      await page.getByRole("link", { name: "Editor" }).click();
      await page.waitForURL(`**/workflows/${workflowId}`);
    });

    await test.step("enable the workflow", async () => {
      await page.getByRole("button", { name: "Draft" }).click();
      await page.getByRole("menuitem", { name: "Enable" }).click();
      await expect(page.getByRole("button", { name: "Enabled" })).toBeVisible();
    });

    await test.step("a call to the Secret URL starts a real run", async () => {
      const webhook = await page.request.get(`/api/v3/workflows/${workflowId}/webhook`);
      expect(webhook.status(), await webhook.text()).toBe(200);
      const { data } = (await webhook.json()) as { data: { url: string } };

      // The caller's own request context: the Secret URL needs no session, only its token.
      const call = await request.post(data.url, { data: { customer: { plan: "starter" } } });
      expect(call.status(), await call.text()).toBe(202);
      const { runId } = (await call.json()) as { runId: string };

      // The app's queue worker runs it; the runs list does not refresh on its own.
      await expect
        .poll(
          async () => {
            const run = await page.request.get(`/api/v3/workflows/runs/${runId}`);
            return ((await run.json()) as { data?: { status: string } }).data?.status;
          },
          { message: "the run never completed", timeout: 30_000 }
        )
        .toBe("completed");
    });

    await test.step("Runs lists the real run, and Test runs the Test run", async () => {
      await page.getByRole("link", { name: "Runs" }).click();
      await page.waitForURL(`**/workflows/${workflowId}/runs`);

      const runs = page.getByTestId("workflow-run-list").getByRole("listitem");
      const lists = page.getByRole("radiogroup", { name: "Show runs" });
      // The radios are visually hidden; their labels are what people click.
      await lists.getByText("Test runs", { exact: true }).click();
      await expect(runs).toHaveCount(1);
      // The flask's screen-reader text: the row is the Test run, not the real run left in view.
      await expect(runs).toContainText("Test");
      await lists.getByText("Runs", { exact: true }).click();
      await expect(runs).toHaveCount(1);
      await expect(runs).toContainText("Completed");
      await expect(runs).not.toContainText("Test");

      // The newest listed run is the one shown.
      const runPanel = page.getByTestId("workflow-run-panel");
      await expect(runPanel.getByRole("listitem").filter({ hasText: IF_ELSE_LABEL })).toContainText(
        /customer\.plan is .enterprise. \(not matched\) → Else/
      );
      await expect(runPanel.getByRole("listitem").filter({ hasText: EMAIL_LABEL })).toContainText(
        "Not taken"
      );
      // The Else branch's Create invite step made the invite; run detail shows its link masked.
      const invite = runPanel.getByRole("listitem").filter({ hasText: INVITE_LABEL });
      await expect(invite).toContainText("Succeeded");
      await expect(invite).toContainText(/\/i\/••••••\?lang=de/);
      await expect(invite).toContainText("A run never keeps an invite's link.");
    });
  });
});

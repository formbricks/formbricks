import { type Browser, type Locator, type Page, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { prisma } from "@formbricks/database";
import { type UsersFixture, login } from "./fixtures/users";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { answerBox, seedOpenTextSurvey } from "./utils/link-survey";
import { SAME_ORIGIN_HEADERS } from "./utils/same-origin";
import { seedResponse } from "./utils/seed";
import { openSeededSurveyInEditor } from "./utils/seeded-editor";

// ENG-3395: restricted surveys, end to end. Relies on the survey readiness marker, which the E2E job
// sets before the suite runs (`e2e.yml`, `authzed:backfill --scope=survey --apply --mark-ready`) — the
// state production runs in. Every other spec activates through `activateSurvey`, which answers the
// Collaborate dialog with "Visible to workspace"; this one keeps it restricted.

const WORKSPACE_NAME = "Visibility Journey";
const VISIBLE_TO_WORKSPACE = "Visible to workspace";
// The authorization projection runs behind an outbox, so a grant or revocation reaches another
// viewer's list a moment after the owner's request returns. Waited for as state, never as time.
const PROJECTION_BUDGET_MS = 60_000;

// The row's link is announced as "{name}, {marker}". The name is a block element, so the computed
// accessible name carries a space before the comma; the pattern allows it.
const markedName = (surveyName: string, marker: string): RegExp => new RegExp(`${surveyName}\\s*, ${marker}`);

const surveyRow = (page: Page, surveyName: string): Locator =>
  page
    .getByTestId("survey-list-table")
    .getByRole("row")
    .filter({ has: page.getByText(surveyName, { exact: true }) });

// Members reach the workspace through a team grant and have no ownership rights on its surveys.
const addTeamMember = async (
  users: UsersFixture,
  organizationId: string,
  workspaceId: string,
  permission: "read" | "readWrite" = "readWrite"
) => {
  const member = await users.create({
    withoutWorkspace: true,
    // Unique: one test can add two members with the same access.
    name: `member-${permission.toLowerCase()}-${randomUUID().slice(0, 8)}`,
  });
  await prisma.membership.create({
    data: { userId: member.id, organizationId, role: "member", accepted: true },
  });
  await prisma.team.create({
    data: {
      name: `Visibility journey ${permission} team ${Date.now()}`,
      organizationId,
      teamUsers: { create: { userId: member.id, role: "contributor" } },
      workspaceTeams: { create: { workspaceId, permission } },
    },
  });
  return prisma.user.findUniqueOrThrow({ where: { id: member.id }, include: { memberships: true } });
};

const openMemberPage = async (
  browser: Browser,
  baseURL: string | undefined,
  member: Awaited<ReturnType<typeof addTeamMember>>
) => {
  // Its own context: the owner's session cookie must not leak into the member's requests.
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await login(member, page);
  return page;
};

// Signed-in creation is where the restricted default is decided, so the survey is created through the
// same v3 endpoint the editor's "Create survey" calls, with the owner's session.
const createSurveyAsOwner = async (page: Page, workspaceId: string, name: string): Promise<string> => {
  const response = await page.context().request.post("/api/v3/surveys", {
    headers: SAME_ORIGIN_HEADERS,
    data: {
      workspaceId,
      name,
      status: "draft",
      defaultLanguage: "en-US",
      blocks: [
        {
          name: "Main Block",
          elements: [
            {
              id: "improve",
              type: "openText",
              headline: { "en-US": "What should we improve?" },
              required: false,
            },
          ],
        },
      ],
      endings: [],
    },
  });
  const body = (await response.json().catch(() => null)) as { data?: { id?: string } } | null;
  expect(response.status(), JSON.stringify(body)).toBe(201);
  if (typeof body?.data?.id !== "string") throw new TypeError("Survey create response carried no id");
  return body.data.id;
};

test.describe("Restricted surveys", () => {
  test("a restricted survey stays with its owner until it is made visible to the workspace", async ({
    page,
    users,
    browser,
    baseURL,
  }) => {
    const surveyName = `Restricted journey ${Date.now()}`;
    // `users.create` also seeds "E2E Seed Survey" straight through Prisma, which is workspace-visible
    // by column default: it is the member's proof of access to the list, so an empty list can never
    // pass for "the restricted survey is hidden".
    const owner = await users.create({ workspaceName: WORKSPACE_NAME });
    if (!owner.organizationId || !owner.workspaceId) throw new Error("Owner workspace was not seeded");
    const { organizationId, workspaceId } = owner;
    const surveysUrl = `/workspaces/${workspaceId}/surveys`;

    await owner.login();
    const surveyId = await createSurveyAsOwner(page, workspaceId, surveyName);
    const member = await addTeamMember(users, organizationId, workspaceId);
    const memberPage = await openMemberPage(browser, baseURL, member);

    await test.step("the owner's new survey starts restricted, marked so, with Collaborate in its menu", async () => {
      await page.goto(surveysUrl);
      const row = surveyRow(page, surveyName);
      await expect(row).toBeVisible();
      await expect(row.getByRole("link")).toHaveAccessibleName(markedName(surveyName, "Restricted"));
      await expect(row.getByRole("link")).not.toHaveAccessibleName(new RegExp(VISIBLE_TO_WORKSPACE));
      // The seeded survey is workspace-visible, so the same list does carry the marker elsewhere.
      await expect(surveyRow(page, "E2E Seed Survey").getByRole("link")).toHaveAccessibleName(
        markedName("E2E Seed Survey", VISIBLE_TO_WORKSPACE)
      );

      // The first click can land before hydration. Retry opening the menu, then check its contents once.
      await clickUntilVisible(row.getByTestId("survey-dropdown-trigger"), page.getByRole("menu"));
      await expect(page.getByRole("menuitem", { name: "Collaborate" })).toBeVisible();
      await page.keyboard.press("Escape");
    });

    await test.step("a team member with write access neither lists nor reads it", async () => {
      await expect(async () => {
        await memberPage.goto(surveysUrl);
        await expect(surveyRow(memberPage, "E2E Seed Survey")).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: PROJECTION_BUDGET_MS });
      await expect(surveyRow(memberPage, surveyName)).toHaveCount(0);

      const status = await memberPage.evaluate(
        async (id) => (await fetch(`/api/v3/surveys/${id}`)).status,
        surveyId
      );
      expect(status).toBe(403);
    });

    await test.step("the owner makes it visible to the workspace without a confirmation", async () => {
      const row = surveyRow(page, surveyName);
      await row.getByTestId("survey-dropdown-trigger").click();
      await page.getByRole("menuitem", { name: "Collaborate" }).click();

      const dialog = page.getByRole("dialog", { name: "Collaborate" });
      await expect(
        dialog.getByText("Choose who in this workspace can see this survey and its responses.")
      ).toBeVisible();
      await expect(dialog.getByRole("radio", { name: "Restricted" })).toBeChecked();
      await dialog.getByText(VISIBLE_TO_WORKSPACE, { exact: true }).click();
      await dialog.getByRole("button", { name: "Save", exact: true }).click();

      await expect(dialog).toBeHidden();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(row.getByRole("link")).toHaveAccessibleName(markedName(surveyName, VISIBLE_TO_WORKSPACE));
    });

    await test.step("the member now sees it, marked, with the tooltip explaining who can see it", async () => {
      const row = surveyRow(memberPage, surveyName);
      await expect(async () => {
        await memberPage.reload();
        await expect(row).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: PROJECTION_BUDGET_MS });
      await expect(row.getByRole("link")).toHaveAccessibleName(markedName(surveyName, VISIBLE_TO_WORKSPACE));

      // A reload can paint the marker before its hover handler is attached. Re-enter it from the name.
      const tooltip = memberPage.getByRole("tooltip");
      await expect(async () => {
        await row.getByText(surveyName, { exact: true }).hover();
        await row.getByRole("link").locator("span[data-state]").first().hover();
        await expect(tooltip).toContainText(VISIBLE_TO_WORKSPACE);
      }).toPass({ timeout: PROJECTION_BUDGET_MS });
      await expect(tooltip).toContainText(
        "Everyone in this workspace can see this survey and its responses."
      );
    });

    await test.step("the owner restricts it again and activates it as restricted", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/edit`);

      // Visible → Restricted always confirms.
      await page.getByRole("button", { name: "Collaborate" }).click();
      const collaborate = page.getByRole("dialog", { name: "Collaborate" });
      await expect(collaborate.getByRole("radio", { name: VISIBLE_TO_WORKSPACE })).toBeChecked();
      await collaborate.getByText("Restricted", { exact: true }).click();
      // Visible to workspace gives everyone access through the workspace; the owner is still "you".
      await expect(collaborate.getByText("(you)")).toBeVisible();
      await collaborate.getByRole("button", { name: "Save", exact: true }).click();

      const confirm = page.getByRole("dialog", { name: "Change visibility to Restricted?" });
      await expect(confirm).toBeVisible();
      await confirm.getByRole("button", { name: "Change to Restricted" }).click();
      await expect(confirm).toBeHidden();

      // A restricted survey opens Collaborate before it goes active, on what is stored.
      await page.getByRole("button", { name: "Activate", exact: true }).click();
      const activate = page.getByRole("dialog", { name: "Collaborate" });
      const activateButton = activate.getByRole("button", { name: "Activate survey" });
      await expect(activate.getByRole("radio", { name: "Restricted" })).toBeChecked();
      await Promise.all([
        page.waitForURL(/\/workspaces\/[^/]+\/surveys\/[^/]+\/distributions(\?.*)?$/),
        activateButton.click(),
      ]);

      await expect
        .poll(async () =>
          prisma.survey.findUniqueOrThrow({
            where: { id: surveyId },
            select: { status: true, visibility: true },
          })
        )
        .toEqual({ status: "inProgress", visibility: "restricted" });
    });

    await test.step("the member no longer sees it", async () => {
      await expect(async () => {
        await memberPage.reload();
        await expect(surveyRow(memberPage, "E2E Seed Survey")).toBeVisible({ timeout: 5_000 });
        await expect(surveyRow(memberPage, surveyName)).toHaveCount(0, { timeout: 1_000 });
      }).toPass({ timeout: PROJECTION_BUDGET_MS });
    });

    await memberPage.context().close();
  });

  test("activating a restricted draft shares it with its owner's team, and Collaborate takes that back", async ({
    page,
    users,
    browser,
    baseURL,
  }) => {
    const surveyName = `Shared journey ${Date.now()}`;
    const admin = await users.create({ workspaceName: WORKSPACE_NAME });
    if (!admin.organizationId || !admin.workspaceId) throw new Error("Workspace was not seeded");
    const { organizationId, workspaceId } = admin;
    const surveysUrl = `/workspaces/${workspaceId}/surveys`;
    const owner = await addTeamMember(users, organizationId, workspaceId);
    const outsider = await addTeamMember(users, organizationId, workspaceId);
    const { teamId } = await prisma.teamUser.findFirstOrThrow({
      where: { userId: owner.id },
      select: { teamId: true },
    });
    // Longer than its row in Collaborate, which has to shorten it to keep the row's controls in view.
    const team = await prisma.team.update({
      where: { id: teamId },
      data: { name: `Consumer Protection Oversight for Mortgage Servicing Partners ${teamId}` },
      select: { id: true, name: true },
    });
    const teammate = await users.create({ withoutWorkspace: true, name: `teammate-${workspaceId}` });
    await prisma.membership.create({
      data: { userId: teammate.id, organizationId, role: "member", accepted: true },
    });
    await prisma.teamUser.create({ data: { teamId: team.id, userId: teammate.id, role: "contributor" } });

    await login(owner, page);
    // The team's workspace access reaches the authorization graph through the outbox.
    await expect(async () => {
      await page.goto(surveysUrl);
      await expect(surveyRow(page, "E2E Seed Survey")).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: PROJECTION_BUDGET_MS });
    const surveyId = await createSurveyAsOwner(page, workspaceId, surveyName);

    await test.step("activation starts with the owner's team at Write and stores it", async () => {
      await page.goto(`${surveysUrl}/${surveyId}/edit`);
      const dialog = page.getByRole("dialog", { name: "Collaborate" });
      await clickUntilVisible(page.getByRole("button", { name: "Activate", exact: true }), dialog);
      const row = dialog.getByRole("listitem").filter({ hasText: team.name });
      await expect(row).toBeVisible();
      await expect(row.getByRole("combobox")).toHaveText("Write");
      await expect(row.getByRole("combobox")).toBeInViewport({ ratio: 1 });
      await Promise.all([
        page.waitForURL(/\/surveys\/[^/]+\/distributions(\?.*)?$/),
        dialog.getByRole("button", { name: "Activate survey" }).click(),
      ]);
      await expect
        .poll(() =>
          prisma.survey.findUniqueOrThrow({
            where: { id: surveyId },
            select: {
              status: true,
              teamCollaborators: { select: { permission: true, teamId: true } },
              visibility: true,
            },
          })
        )
        .toEqual({
          status: "inProgress",
          teamCollaborators: [{ permission: "write", teamId: team.id }],
          visibility: "restricted",
        });
    });

    const teammatePage = await openMemberPage(
      browser,
      baseURL,
      await prisma.user.findUniqueOrThrow({ where: { id: teammate.id }, include: { memberships: true } })
    );
    const outsiderPage = await openMemberPage(browser, baseURL, outsider);

    await test.step("a teammate finds it and can edit it, without the owners' banner or Collaborate", async () => {
      const row = surveyRow(teammatePage, surveyName);
      await expect(async () => {
        await teammatePage.goto(surveysUrl);
        await expect(row).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: PROJECTION_BUDGET_MS });
      await expect(row.getByRole("link")).toHaveAccessibleName(markedName(surveyName, "Restricted"));
      const { edit } = surveyActions(teammatePage);
      await clickUntilVisible(row.getByTestId("survey-dropdown-trigger"), edit);
      await expect(teammatePage.getByRole("menuitem", { name: "Collaborate" })).toHaveCount(0);
      await teammatePage.goto(`${surveysUrl}/${surveyId}/summary`);
      await expect(teammatePage.getByRole("heading", { name: surveyName })).toBeVisible();
      await expect(teammatePage.getByText("You can see it because")).toHaveCount(0);
    });

    await test.step("someone with the same workspace access outside the team finds nothing", async () => {
      await expect(async () => {
        await outsiderPage.goto(surveysUrl);
        await expect(surveyRow(outsiderPage, "E2E Seed Survey")).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: PROJECTION_BUDGET_MS });
      await expect(surveyRow(outsiderPage, surveyName)).toHaveCount(0);
      await outsiderPage.goto(`${surveysUrl}/${surveyId}/summary`);
      await expect(outsiderPage.getByRole("heading", { name: "Page not found" })).toBeVisible();
    });

    await test.step("lowered to Read, the teammate can still copy the survey but not edit it", async () => {
      await page.goto(surveysUrl);
      const collaborate = page.getByRole("menuitem", { name: "Collaborate" });
      await clickUntilVisible(
        surveyRow(page, surveyName).getByTestId("survey-dropdown-trigger"),
        collaborate
      );
      await collaborate.click();
      const dialog = page.getByRole("dialog", { name: "Collaborate" });
      await dialog.getByRole("listitem").filter({ hasText: team.name }).getByRole("combobox").click();
      await page.getByRole("option", { name: "Read", exact: true }).click();
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect(dialog).toBeHidden();

      await teammatePage.goto(surveysUrl);
      const copyTo = teammatePage.getByTestId("copy-to-workspace");
      await clickUntilVisible(
        surveyRow(teammatePage, surveyName).getByTestId("survey-dropdown-trigger"),
        copyTo
      );
      await expect(surveyActions(teammatePage).edit).toHaveCount(0);
      await copyTo.click();
      await expect(teammatePage.getByRole("dialog", { name: "Copy survey" })).toBeVisible();
    });

    await test.step("removing the team takes the survey away from the teammate", async () => {
      await page.goto(surveysUrl);
      const row = surveyRow(page, surveyName);
      const collaborate = page.getByRole("menuitem", { name: "Collaborate" });
      await clickUntilVisible(row.getByTestId("survey-dropdown-trigger"), collaborate);
      await collaborate.click();
      const dialog = page.getByRole("dialog", { name: "Collaborate" });
      await dialog.getByRole("button", { name: `Remove access for ${team.name}` }).click();
      // The removed row takes its button along: focus goes on to the field instead of being lost.
      await expect(dialog.getByRole("combobox", { name: "Add teams or people" })).toBeFocused();
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect(dialog).toBeHidden();

      // Taking access away is done before the save answers, so there is nothing to wait for.
      const status = (await teammatePage.request.get(`/api/v3/surveys/${surveyId}`)).status();
      expect(status).toBe(403);
      await teammatePage.goto(surveysUrl);
      await expect(surveyRow(teammatePage, "E2E Seed Survey")).toBeVisible();
      await expect(surveyRow(teammatePage, surveyName)).toHaveCount(0);
    });

    await Promise.all([teammatePage.context().close(), outsiderPage.context().close()]);
  });
});

const surveyActions = (page: Page) => ({
  edit: page.getByRole("link", { name: "Edit", exact: true }),
  pause: page.getByTestId("survey-status-action-pause"),
  remove: page.getByRole("menuitem", { name: "Delete", exact: true }),
});

test("read-only members can see results, while writers can edit, publish and delete", async ({
  page,
  browser,
  users,
  baseURL,
}) => {
  const {
    user: owner,
    workspaceId,
    surveyId: id,
    question,
  } = await seedOpenTextSurvey(users, "What should we keep?", "draft");
  const [reader, writer] = await Promise.all([
    addTeamMember(users, owner.organizationId, workspaceId, "read"),
    addTeamMember(users, owner.organizationId, workspaceId, "readWrite"),
  ]);
  const list = `/workspaces/${workspaceId}/surveys`;
  const survey = `${list}/${id}`;
  const api = `/api/v3/surveys/${id}`;
  const name = "Published by a member";

  await login(reader, page);
  await test.step("a reader cannot open the editor or mutate the draft directly", async () => {
    await page.goto(`${survey}/edit`);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    expect((await page.request.get(api)).status()).toBe(200);
    for (const data of [{ name }, { status: "inProgress" }]) {
      const result = await page.request.patch(api, { headers: SAME_ORIGIN_HEADERS, data });
      expect(result.status()).toBe(403);
    }
    expect((await page.request.delete(api, { headers: SAME_ORIGIN_HEADERS })).status()).toBe(403);
  });

  const writerPage = await openMemberPage(browser, baseURL, writer);
  try {
    await test.step("a writer renames the draft and activates it", async () => {
      // Leave room for the storage warning on local installations without an S3 endpoint.
      await writerPage.setViewportSize({ width: 1600, height: 900 });
      await openSeededSurveyInEditor(writerPage, { workspaceId, surveyId: id });
      // The name and Activate button render before hydration. The preview mounts only once the
      // editor can handle both the rename and the click.
      await answerBox(writerPage, question).waitFor();
      await writerPage.getByRole("textbox", { name: "Survey name" }).fill(name);
      // The draft is already workspace-visible, so activation needs no visibility choice.
      await writerPage.getByRole("button", { name: "Activate", exact: true }).click();
      await writerPage.waitForURL((url) => url.pathname === `${survey}/distributions`);
      await expect
        .poll(() =>
          prisma.survey.findUnique({
            where: { id },
            select: { name: true, status: true },
          })
        )
        .toEqual({ name, status: "inProgress" });
    });

    await test.step("a reader sees the answer but has no edit, status or delete actions", async () => {
      const answer = "The weekly digest";
      await seedResponse({ surveyId: id, data: { [question.id]: answer } });
      await page.goto(`${survey}/responses`);
      await expect(page.getByText(answer).first()).toBeVisible();
      await Promise.all([page.goto(list), writerPage.goto(list)]);
      await clickUntilVisible(
        surveyRow(page, name).getByTestId("survey-dropdown-trigger"),
        page.getByTestId("survey-export-submenu")
      );
      const { edit, pause, remove } = surveyActions(page);
      await expect(edit).toHaveCount(0);
      await expect(pause).toHaveCount(0);
      await expect(remove).toHaveCount(0);
    });

    await test.step("a writer can delete the published survey", async () => {
      const row = surveyRow(writerPage, name);
      const { edit, pause, remove } = surveyActions(writerPage);
      await clickUntilVisible(row.getByTestId("survey-dropdown-trigger"), remove);
      await expect(edit).toBeVisible();
      await expect(pause).toBeVisible();
      await remove.click();
      await writerPage
        .getByRole("dialog")
        .getByRole("button", { name: "Delete survey", exact: true })
        .click();
      await expect(writerPage.getByText("Survey deleted successfully", { exact: true })).toBeVisible();
      await expect(row).toHaveCount(0);
    });
  } finally {
    await writerPage.context().close();
  }
});

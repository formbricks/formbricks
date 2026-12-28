// The workspace fixture seeds a survey per workspace and serves OAuth JWKS.
import { seedWorkspace } from "./__mocks__/mcp-workspace-access-integration-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { type TMcpToolCallOutcome, callMcpTool, succeeded, toolText } from "@/integration/mcp-client";
import { createUser, grant, registerClient, signIn } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { resetSurveyVisibilityReadinessMemo, setProjectionScopeReady } from "@/lib/authzed/scope-readiness";
import type { TMcpGrantAccessSelection } from "./grant";
import { lockMcpGrant, projectMcpGrants, writeMcpGrant } from "./grant-store";

/** The preview link tools (ENG-8496) through `/api/mcp`, on real Postgres, SpiceDB and the OAuth flow. */

// The audit log is queued through `after()`, which needs a request scope the harness doesn't have.
vi.mock("@/app/api/v3/lib/audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/api/v3/lib/audit")>()),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));

const EMAIL = "mcp-preview-link@example.com";
const PASSWORD = "Correct-Horse1";

const dataOf = (outcome: TMcpToolCallOutcome) => {
  expect(succeeded(outcome), toolText(outcome)).toBe(true);
  return (JSON.parse(toolText(outcome)) as { data: { enabled: boolean; link: string | null } }).data;
};

const setUp = async (role: "owner" | "member") => {
  await resetDb();
  await createUser(EMAIL, PASSWORD, "Member");
  const { cookie, userId } = await signIn(EMAIL, PASSWORD);
  const { id: organizationId } = await prisma.organization.create({ data: { name: "Preview links" } });
  await prisma.membership.create({ data: { userId, organizationId, role, accepted: true } });
  const inside = await seedWorkspace(organizationId, "Inside", userId);
  const outside = await seedWorkspace(organizationId, "Outside", userId);
  const { id: teamId } = await prisma.team.create({ data: { name: "Team", organizationId } });
  await prisma.teamUser.create({ data: { teamId, userId, role: "contributor" } });
  await prisma.workspaceTeam.create({
    data: { teamId, workspaceId: inside.workspaceId, permission: "readWrite" },
  });
  await synchronizeAuthzedIntegrationFixture();
  await setProjectionScopeReady("survey", "integration");
  resetSurveyVisibilityReadinessMemo();
  const clientId = await registerClient("Preview link client");
  const { access_token: accessToken } = await grant(cookie, clientId, "surveys:read surveys:write");

  const setGrant = async (surveys: "read" | "write", access?: TMcpGrantAccessSelection) => {
    const saved = await prisma.$transaction(async (tx) => {
      const ids = { userId, clientId };
      return writeMcpGrant(tx, {
        ...ids,
        before: await lockMcpGrant(tx, ids),
        permissions: { surveys },
        access,
      });
    });
    await projectMcpGrants([saved.after.id]);
  };
  const call = (tool: string, surveyId: string, args: Record<string, unknown> = {}) =>
    callMcpTool({ accessToken }, tool, { surveyId, ...args });

  return { organizationId, inside, outside, setGrant, call };
};

describe("preview link tools", () => {
  let setup: Awaited<ReturnType<typeof setUp>>;

  beforeEach(async () => {
    setup = await setUp("owner");
  }, 120_000);

  test("an agent turns the link on, resets it and turns it off again", async () => {
    const { call, inside, setGrant } = setup;
    await setGrant("write");
    expect(dataOf(await call("get_survey_preview_link", inside.surveyId))).toMatchObject({
      enabled: false,
      link: null,
    });

    // This harness client can't show a prompt, so without `confirm` nothing happens.
    await call("set_survey_preview_link", inside.surveyId, { enabled: true });
    expect(await prisma.surveyPreviewLink.count()).toBe(0);

    const on = dataOf(
      await call("set_survey_preview_link", inside.surveyId, { enabled: true, confirm: true })
    );
    expect(on.link).toMatch(/\/preview\/[^/]+$/);
    await setGrant("read");
    expect(dataOf(await call("get_survey_preview_link", inside.surveyId)).link).toBe(on.link);
    await setGrant("write");

    const reset = dataOf(await call("reset_survey_preview_link", inside.surveyId, { confirm: true }));
    expect(reset.enabled).toBe(true);
    expect(reset.link).not.toBe(on.link);

    const off = dataOf(await call("set_survey_preview_link", inside.surveyId, { enabled: false }));
    expect(off).toMatchObject({ enabled: false, link: null });
  });

  test("a read grant is refused every change", async () => {
    await setup.setGrant("read");
    for (const [tool, args] of [
      ["set_survey_preview_link", { enabled: true, confirm: true }],
      ["reset_survey_preview_link", { confirm: true }],
    ] as const) {
      const outcome = await setup.call(tool, setup.inside.surveyId, args);
      expect(outcome.result?.isError, toolText(outcome)).toBe(true);
      expect(toolText(outcome)).toContain("Surveys: Write");
    }
    expect(await prisma.surveyPreviewLink.count()).toBe(0);
  });

  test("a survey outside the grant's workspaces is refused", async () => {
    const { call, inside, outside, setGrant } = setup;
    await setGrant("write", { access: "workspaces", workspaceIds: [inside.workspaceId] });
    // The selection reaches the survey inside it, so the refusals below come from the selection alone.
    expect(dataOf(await call("get_survey_preview_link", inside.surveyId)).enabled).toBe(false);
    for (const [tool, args] of [
      ["get_survey_preview_link", {}],
      ["set_survey_preview_link", { enabled: true, confirm: true }],
      ["reset_survey_preview_link", { confirm: true }],
    ] as const) {
      const outcome = await call(tool, outside.surveyId, args);
      expect(outcome.result?.isError, `${tool}: ${toolText(outcome)}`).toBe(true);
    }
    expect(await prisma.surveyPreviewLink.count()).toBe(0);
  });

  test("a restricted survey its member can't see is refused", async () => {
    const { call, inside, setGrant } = await setUp("member");
    await setGrant("write");
    dataOf(await call("get_survey_preview_link", inside.surveyId));

    const owner = await prisma.user.create({ data: { email: "someone-else@example.com", name: "Someone" } });
    await prisma.survey.update({
      where: { id: inside.surveyId },
      data: { ownerId: owner.id, visibility: "restricted" },
    });
    await drainAuthzedOutbox();
    await synchronizeAuthzedIntegrationFixture();

    for (const [tool, args] of [
      ["get_survey_preview_link", {}],
      ["set_survey_preview_link", { enabled: true, confirm: true }],
    ] as const) {
      const outcome = await call(tool, inside.surveyId, args);
      expect(outcome.result?.isError, `${tool}: ${toolText(outcome)}`).toBe(true);
    }
    expect(await prisma.surveyPreviewLink.count()).toBe(0);
  }, 120_000);
});

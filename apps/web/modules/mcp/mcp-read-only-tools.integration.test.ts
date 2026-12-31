// The workspace fixture supplies the survey, workflow and run, enables Workflows and serves OAuth JWKS.
import { seedWorkspace } from "./__mocks__/mcp-workspace-access-integration-setup";
import { McpServer } from "@modelcontextprotocol/server";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { callMcpTool, succeeded, toolText } from "@/integration/mcp-client";
import { createUser, grant, registerClient, signIn } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { getMcpGrant } from "./grant-store";
import { type TMcpPermissionRequirement, getMcpPermissionScope } from "./permissions";
import * as guard from "./tools/guard-permissions";
import { SURVEY_BLOCK_EXAMPLE } from "./tools/survey-document-description";
import { registerSurveyTools } from "./tools/surveys";
import { registerWorkflowTools } from "./tools/workflows";

// Observe the real registrations once, leaving the guard in place for every /api/mcp call.
const readOnlyTools = () => {
  const server = new McpServer({ name: "read-only", version: "1.0.0" });
  const registrations = vi.spyOn(guard, "registerMcpTool");
  const tools = new Map<string, readonly TMcpPermissionRequirement[]>();
  try {
    registerSurveyTools(server);
    registerWorkflowTools(server);
    for (const [, name, , declaration] of registrations.mock.calls) {
      // As in tool-annotations.test.ts, ask input-dependent tools for their minimum requirements.
      const fixed = "byInput" in declaration ? declaration.byInput({}, undefined) : declaration;
      const requirements = "anyOf" in fixed ? fixed.anyOf : fixed;
      if (!requirements.every(({ level }) => level === "read")) continue;
      // One alternative must suffice for an any-of gate.
      tools.set(name, "anyOf" in fixed ? [fixed.anyOf[0]] : requirements);
    }
  } finally {
    registrations.mockRestore();
  }
  return tools;
};

const EXCEPTIONS = {
  get_survey_visibility: "Even reading visibility requires survey.change_visibility.",
  list_survey_collaborator_candidates: "Only someone who may change a survey's visibility can list them.",
};

const setUpReader = async () => {
  await resetDb();
  const email = "mcp-reader@example.com";
  const password = "Correct-Horse1";
  await createUser(email, password, "Reader");
  const { cookie, userId } = await signIn(email, password);
  const { id: organizationId } = await prisma.organization.create({ data: { name: "Read access" } });
  await prisma.membership.create({ data: { userId, organizationId, role: "member", accepted: true } });
  const resources = await seedWorkspace(organizationId, "Workspace", userId);
  const { id: teamId } = await prisma.team.create({ data: { name: "Readers", organizationId } });
  await prisma.teamUser.create({ data: { teamId, userId, role: "contributor" } });
  await prisma.workspaceTeam.create({
    data: { teamId, workspaceId: resources.workspaceId, permission: "read" },
  });
  await synchronizeAuthzedIntegrationFixture();
  const clientId = await registerClient("Workspace reader");
  return { cookie, userId, clientId, ...resources };
};

type TReader = Awaited<ReturnType<typeof setUpReader>>;
const CASES: Record<string, (reader: TReader) => Record<string, unknown>> = {
  list_surveys: ({ workspaceId }) => ({ workspaceId }),
  get_survey: ({ surveyId }) => ({ surveyId }),
  validate_survey: ({ workspaceId }) => ({
    operation: "create",
    data: { workspaceId, name: "Draft", blocks: [SURVEY_BLOCK_EXAMPLE] },
  }),
  list_workflows: ({ workspaceId }) => ({ workspaceId }),
  get_workflow: ({ workflowId }) => ({ workflowId }),
  list_workflow_runs: ({ workspaceId }) => ({ workspaceId }),
  get_workflow_run: ({ runId }) => ({ runId }),
  test_workflow: ({ workflowId }) => ({ workflowId }),
};

describe("survey and workflow tools with read-only workspace access", () => {
  const tools = readOnlyTools();
  let reader: TReader;

  beforeAll(async () => {
    reader = await setUpReader();
  }, 120_000);

  test("each read-only registration has a call or a reason for exclusion", () => {
    for (const reason of Object.values(EXCEPTIONS)) expect(reason.trim()).not.toBe("");
    expect([...tools.keys()].sort()).toEqual([...Object.keys(CASES), ...Object.keys(EXCEPTIONS)].sort());
  });

  const grantReadAccess = async (name: string) => {
    const requirements = tools.get(name);
    if (!requirements) throw new Error(`Missing read-only registration for ${name}`);
    const scopes = [...new Set(requirements.map(getMcpPermissionScope))].join(" ");
    const permissions = Object.fromEntries(requirements.map(({ permission, level }) => [permission, level]));
    const { access_token } = await grant(reader.cookie, reader.clientId, scopes, {
      prompt: "consent",
      mcpGrant: { permissions },
    });
    // Workflow runs and workflows share a scope. Check that consent saved only the requested permissions.
    expect((await getMcpGrant(reader.userId, reader.clientId))?.permissions).toEqual(permissions);

    return { accessToken: access_token };
  };

  test.each(Object.entries(CASES))("%s succeeds with only its declared permissions", async (name, args) => {
    const outcome = await callMcpTool(await grantReadAccess(name), name, args(reader));
    expect(succeeded(outcome), toolText(outcome)).toBe(true);
  });

  test("validate_survey accepts a patch with read-only access", async () => {
    const credential = await grantReadAccess("validate_survey");
    const outcome = await callMcpTool(credential, "validate_survey", {
      operation: "patch",
      surveyId: reader.surveyId,
      data: { name: "Updated survey" },
    });

    expect(succeeded(outcome), toolText(outcome)).toBe(true);
    expect(outcome.result?.structuredContent).toMatchObject({ data: { operation: "patch", valid: true } });
  });
});

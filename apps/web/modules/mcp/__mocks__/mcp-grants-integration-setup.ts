import { beforeAll, expect, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  type TMcpToolCallOutcome,
  callMcpTool,
  serveJwksFromAuthHandler,
  toolText,
} from "@/integration/mcp-client";
import { createUser, registerClient, signIn } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { MCP_OAUTH_SCOPES, getMcpResourceUrl } from "@/modules/auth/lib/oauth-urls";

/**
 * ENG-7149 against the real Better Auth instance, Postgres and SpiceDB: every MCP connection has a grant,
 * and every tool call through `/api/mcp` is held to it. Tokens come from the real OAuth flow (DCR,
 * authorize, consent, code exchange) and every call goes through the route, as a client's would.
 *
 * A grant narrower than the client's scopes is set with `writeMcpGrant`, the store Authorized apps' Edit
 * will write through (ENG-7152), since no screen sets one yet.
 */

vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>()),
  queueAuditEventBackground: vi.fn(() => Promise.resolve()),
}));

/** A survey `patch_survey` accepts: the v3 contract needs at least one block. */
const BLOCKS = [
  {
    id: "clbk1234567890123456789099",
    name: "Main Block",
    elements: [
      {
        id: "improve",
        type: "openText",
        headline: { default: "What should we improve?" },
        required: true,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  },
];

// The real grant claim, which a test can turn off for one token to mint one as the previous release did.
vi.mock("@/modules/auth/lib/mcp-grant-token-claim", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/auth/lib/mcp-grant-token-claim")>();
  return { ...actual, mcpGrantAccessTokenClaims: vi.fn(actual.mcpGrantAccessTokenClaims) };
});

const PASSWORD = "Correct-Horse1";
const EMAIL = "mcp-grants@example.com";
export const EVERYTHING = MCP_OAUTH_SCOPES.join(" ");

export type TSetup = {
  cookie: string;
  userId: string;
  organizationId: string;
  workspaceId: string;
  surveyId: string;
  clientId: string;
};

/**
 * The one account of a test (sign-up is only open on an instance with no users) in one organization with
 * one workspace and a draft survey. `role` is the user's own standing: an owner, or a member whose team
 * only reads the workspace.
 */
export const setUp = async (role: "owner" | "readOnlyMember" = "owner"): Promise<TSetup> => {
  await resetDb();
  await prisma.oauthResource.createMany({
    data: [{ identifier: getMcpResourceUrl(), name: "Formbricks MCP", allowedScopes: [...MCP_OAUTH_SCOPES] }],
    skipDuplicates: true,
  });
  await createUser(EMAIL, PASSWORD, "Grant owner");
  const { cookie, userId } = await signIn(EMAIL, PASSWORD);
  const organization = await prisma.organization.create({ data: { name: "Grants org" } });
  await prisma.membership.create({
    data: {
      userId,
      organizationId: organization.id,
      role: role === "owner" ? "owner" : "member",
      accepted: true,
    },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Grants", organizationId: organization.id },
  });
  if (role === "readOnlyMember") {
    const team = await prisma.team.create({ data: { name: "Readers", organizationId: organization.id } });
    await prisma.teamUser.create({ data: { role: "contributor", teamId: team.id, userId } });
    await prisma.workspaceTeam.create({
      data: { permission: "read", teamId: team.id, workspaceId: workspace.id },
    });
  }
  const survey = await prisma.survey.create({
    data: { name: "Draft", type: "link", workspaceId: workspace.id, blocks: BLOCKS as never },
  });
  await synchronizeAuthzedIntegrationFixture();
  const clientId = await registerClient("grants client");
  return {
    cookie,
    userId,
    organizationId: organization.id,
    workspaceId: workspace.id,
    surveyId: survey.id,
    clientId,
  };
};

export const listSurveys = (accessToken: string, setup: TSetup) =>
  callMcpTool({ accessToken }, "list_surveys", { workspaceId: setup.workspaceId });

export const renameSurvey = (accessToken: string, setup: TSetup) =>
  callMcpTool({ accessToken }, "patch_survey", { surveyId: setup.surveyId, data: { name: "Renamed" } });

/** The problem a refused tool answered with; a tool result carries it under `error`. */
export const problemOf = (outcome: TMcpToolCallOutcome) =>
  (JSON.parse(toolText(outcome)) as { error: { status: number; code: string; detail: string } }).error;

/** A request refused before any tool ran, the way an expired or revoked token is. */
export const expectUnauthenticated = (outcome: TMcpToolCallOutcome) => {
  expect(outcome.status).toBe(401);
  expect(outcome.result).toBeUndefined();
};

beforeAll(() => {
  serveJwksFromAuthHandler();
});

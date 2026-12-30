import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  type TMcpToolCallOutcome,
  callMcpTool,
  serveJwksFromAuthHandler,
  succeeded,
  toolText,
} from "@/integration/mcp-client";
import { createUser, grant, registerClient, signIn } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { resetSurveyVisibilityReadinessMemo, setProjectionScopeReady } from "@/lib/authzed/scope-readiness";
import { MCP_OAUTH_SCOPES, getMcpResourceUrl } from "@/modules/auth/lib/oauth-urls";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";
import type { TMcpGrantPermissions } from "./grant";
import { getMcpGrant, lockMcpGrant, writeMcpGrant } from "./grant-store";

/**
 * The Embedded Data library tools (ENG-8404) through `POST /api/mcp`, as a client calls them: a token from
 * the real OAuth flow, the connection's grant, the tool guard, the operations, Postgres and SpiceDB.
 */

vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>()),
  queueAuditEvent: vi.fn(() => Promise.resolve()),
  queueAuditEventBackground: vi.fn(() => Promise.resolve()),
}));

const PASSWORD = "Correct-Horse1";
const EMAIL = "mcp-embedded-data@example.com";
const EVERYTHING = MCP_OAUTH_SCOPES.join(" ");
const FIELD = { key: "plan_tier", name: "Plan tier", source: "ingested" };

/** An owner of one workspace, whose survey keeps a passed-in field of its own. */
const setUp = async () => {
  await resetDb();
  await prisma.oauthResource.createMany({
    data: [{ identifier: getMcpResourceUrl(), name: "Formbricks MCP", allowedScopes: [...MCP_OAUTH_SCOPES] }],
    skipDuplicates: true,
  });
  await createUser(EMAIL, PASSWORD, "Owner");
  const { cookie, userId } = await signIn(EMAIL, PASSWORD);
  const organization = await prisma.organization.create({ data: { name: "Library org" } });
  await prisma.membership.create({
    data: { userId, organizationId: organization.id, role: "owner", accepted: true },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Library", organizationId: organization.id },
  });
  const survey = await prisma.survey.create({
    data: { name: "Feedback", type: "link", status: "inProgress", workspaceId: workspace.id },
  });
  const ownField = await prisma.embeddedData.create({
    data: { name: "Region", source: "ingested", workspaceId: workspace.id, surveyId: survey.id },
  });
  await prisma.surveyEmbeddedData.create({
    data: {
      workspaceId: workspace.id,
      surveyId: survey.id,
      embeddedDataId: ownField.id,
      storageKey: "region",
      order: 0,
    },
  });
  await synchronizeAuthzedIntegrationFixture();
  const clientId = await registerClient("library client");
  return {
    cookie,
    userId,
    clientId,
    organizationId: organization.id,
    workspaceId: workspace.id,
    surveyId: survey.id,
    ownFieldId: ownField.id,
  };
};

const problemOf = (outcome: TMcpToolCallOutcome) =>
  (
    JSON.parse(toolText(outcome)) as {
      error: { status: number; detail: string; invalid_params?: { name: string; code?: string }[] };
    }
  ).error;
const dataOf = (outcome: TMcpToolCallOutcome): unknown => {
  expect(succeeded(outcome), toolText(outcome)).toBe(true);
  return outcome.result?.structuredContent?.data;
};

const createdOf = (outcome: TMcpToolCallOutcome) => dataOf(outcome) as TCreated;

beforeAll(() => {
  serveJwksFromAuthHandler();
});

let setup: Awaited<ReturnType<typeof setUp>>;
let token: string;
beforeEach(async () => {
  setup = await setUp();
  ({ access_token: token } = await grant(setup.cookie, setup.clientId, EVERYTHING));
  vi.mocked(queueAuditEvent).mockClear();
}, 120_000);

const setGrant = (permissions: TMcpGrantPermissions) =>
  prisma.$transaction(async (tx) => {
    const ids = { userId: setup.userId, clientId: setup.clientId };
    return writeMcpGrant(tx, { ...ids, before: await lockMcpGrant(tx, ids), permissions });
  });
const call = (name: string, args: Record<string, unknown>) => callMcpTool({ accessToken: token }, name, args);
const list = () => call("list_embedded_data_fields", { workspaceId: setup.workspaceId });
const create = (fields: object[]) =>
  call("create_embedded_data_fields", { workspaceId: setup.workspaceId, fields });
const promote = (args: object = {}) =>
  call("promote_survey_embedded_field", {
    surveyId: setup.surveyId,
    storageKey: "region",
    key: "region",
    ...args,
  });
const libraryCount = () =>
  prisma.embeddedData.count({ where: { workspaceId: setup.workspaceId, key: { not: null } } });

type TCreated = { summary: object; rows: { id: string; status: string; stored?: object }[] };

describe("the grant", () => {
  test("a new connection's grant gives Embedded Data at its Surveys level", async () => {
    expect((await getMcpGrant(setup.userId, setup.clientId))?.permissions.embeddedData).toBe("write");
  });

  test("Surveys: Write alone, which grants from before the permission have, reaches no tool", async () => {
    await setGrant({ surveys: "write" });

    for (const outcome of [await list(), await create([FIELD]), await promote()]) {
      expect(problemOf(outcome)).toMatchObject({ status: 403 });
      expect(problemOf(outcome).detail).toContain("Embedded Data:");
    }
    expect(await libraryCount()).toBe(0);
  });

  test("Embedded Data without Surveys neither names surveys nor takes a survey's field", async () => {
    await setGrant({ embeddedData: "write" });

    expect(problemOf(await list()).detail).toContain("Surveys: Read");
    expect(problemOf(await promote()).detail).toContain("Surveys: Write");
    expect(createdOf(await create([FIELD])).summary).toMatchObject({ created: 1 });
    expect(await prisma.embeddedData.findUnique({ where: { id: setup.ownFieldId } })).toMatchObject({
      key: null,
    });
  });

  test("Embedded Data: Read lists, and can't write", async () => {
    await setGrant({ embeddedData: "read", surveys: "write" });

    expect(dataOf(await list())).toEqual([]);
    expect(problemOf(await create([FIELD])).status).toBe(403);
    expect(problemOf(await promote()).status).toBe(403);
    expect(await libraryCount()).toBe(0);
  });

  test("an API key has no access, as on /api/internal/embedded-data", async () => {
    const { actualKey } = await createApiKey(setup.organizationId, setup.userId, {
      label: "mcp",
      workspacePermissions: [{ workspaceId: setup.workspaceId, permission: "manage" }],
      organizationAccess: { accessControl: { read: false, write: false } },
    });
    await synchronizeAuthzedIntegrationFixture();

    const listed = await callMcpTool({ apiKey: actualKey }, "list_embedded_data_fields", {
      workspaceId: setup.workspaceId,
    });
    expect(problemOf(listed)).toMatchObject({ status: 403 });
    expect(problemOf(listed).detail).toContain("signed-in user");
  });
});

describe("creating, listing and editing", () => {
  test("creates, repeats without a change, reports a conflict, and edits", async () => {
    const created = createdOf(await create([FIELD, { ...FIELD, key: "score", source: "computed" }]));
    expect(created.summary).toEqual({ created: 2, unchanged: 0, conflict: 0 });
    expect(queueAuditEvent).toHaveBeenCalledTimes(1);

    const repeated = createdOf(await create([FIELD, { ...FIELD, key: "score", source: "ingested" }]));
    expect(repeated.rows).toEqual([
      expect.objectContaining({ id: created.rows[0].id, status: "unchanged" }),
      expect.objectContaining({ id: created.rows[1].id, status: "conflict" }),
    ]);
    expect(repeated.rows[1].stored).toMatchObject({ source: "computed" });
    expect(queueAuditEvent).toHaveBeenCalledTimes(1);

    const edited = await call("update_embedded_data_field", {
      embeddedDataId: created.rows[0].id,
      name: "Tier",
      defaultValue: "free",
      locked: true,
    });
    expect(dataOf(edited)).toMatchObject({ key: "plan_tier", name: "Tier", defaultValue: "free" });
    expect(dataOf(await list())).toEqual([
      expect.objectContaining({ key: "plan_tier", name: "Tier", surveyCount: 0 }),
      expect.objectContaining({ key: "score" }),
    ]);
  });

  test("one bad field refuses them all, each bad one named", async () => {
    const outcome = await create([
      FIELD,
      { ...FIELD, key: "Bad-Key" },
      { ...FIELD, key: "lang" },
      { ...FIELD, key: "count", dataType: "number", defaultValue: "three" },
      FIELD,
    ]);

    expect(problemOf(outcome).status).toBe(422);
    expect(problemOf(outcome).invalid_params?.map(({ name }) => name)).toEqual([
      "fields.1.key",
      "fields.2.key",
      "fields.3.defaultValue",
      "fields.4.key",
    ]);
    expect(await libraryCount()).toBe(0);
  });

  test("a field in another organization can't be listed, added to or edited", async () => {
    const elsewhere = await prisma.organization.create({ data: { name: "Not mine" } });
    const theirs = await prisma.workspace.create({ data: { name: "Theirs", organizationId: elsewhere.id } });
    const field = await prisma.embeddedData.create({
      data: { key: "theirs", name: "Theirs", source: "ingested", workspaceId: theirs.id },
    });
    await synchronizeAuthzedIntegrationFixture();

    const outcomes = [
      await call("list_embedded_data_fields", { workspaceId: theirs.id }),
      await call("create_embedded_data_fields", { workspaceId: theirs.id, fields: [FIELD] }),
      await call("update_embedded_data_field", { embeddedDataId: field.id, name: "Mine" }),
    ];

    for (const outcome of outcomes) expect(problemOf(outcome).status).toBe(403);
    expect(await prisma.embeddedData.findMany({ where: { workspaceId: theirs.id } })).toMatchObject([
      { name: "Theirs" },
    ]);
  });

  test("a survey's own field can't be edited here", async () => {
    const outcome = await call("update_embedded_data_field", {
      embeddedDataId: setup.ownFieldId,
      name: "Renamed",
    });

    expect(problemOf(outcome).status).toBe(403);
  });
});

describe("promoting a survey's field", () => {
  test("moves it into the library, linked as before, once", async () => {
    expect(dataOf(await promote())).toMatchObject({ id: setup.ownFieldId, key: "region" });

    expect(await prisma.surveyEmbeddedData.findMany({ where: { surveyId: setup.surveyId } })).toMatchObject([
      { embeddedDataId: setup.ownFieldId, storageKey: "region" },
    ]);
    expect(dataOf(await list())).toEqual([
      expect.objectContaining({
        key: "region",
        surveyCount: 1,
        surveys: [{ id: setup.surveyId, name: "Feedback", status: "inProgress" }],
      }),
    ]);
    expect(problemOf(await promote({ key: "other" })).status).toBe(409);
    expect(await libraryCount()).toBe(1);
  });

  test("an unknown storage key is named", async () => {
    const problem = problemOf(await promote({ storageKey: "nope" }));

    expect(problem.status).toBe(422);
    expect(problem.invalid_params).toEqual([expect.objectContaining({ name: "storageKey" })]);
  });

  test("a member who can write in the workspace can't promote from a survey hidden from them", async () => {
    const [owner] = await Promise.all([
      prisma.user.create({ data: { name: "Survey owner", email: "survey-owner@example.com" } }),
      prisma.membership.updateMany({ where: { userId: setup.userId }, data: { role: "member" } }),
      prisma.team.create({
        data: {
          name: "Writers",
          organizationId: setup.organizationId,
          teamUsers: { create: { userId: setup.userId, role: "contributor" } },
          workspaceTeams: { create: { workspaceId: setup.workspaceId, permission: "readWrite" } },
        },
      }),
    ]);
    await prisma.survey.update({
      where: { id: setup.surveyId },
      data: { visibility: "restricted", ownerId: owner.id },
    });
    await synchronizeAuthzedIntegrationFixture();
    await setProjectionScopeReady("survey", "integration");
    resetSurveyVisibilityReadinessMemo();

    // The same member may write to the library, so the refusal below is the survey's.
    expect(createdOf(await create([FIELD])).summary).toMatchObject({ created: 1 });
    const hidden = problemOf(await promote());
    const unknown = problemOf(await promote({ surveyId: "clsv000000000000000000001" }));

    expect(hidden.status).toBe(403);
    expect(hidden.detail).toBe(unknown.detail);
    expect(await prisma.embeddedData.findUnique({ where: { id: setup.ownFieldId } })).toMatchObject({
      key: null,
    });
  });
});

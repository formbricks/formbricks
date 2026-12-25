import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { listSuggestedSurveyCollaborators } from "@/app/api/internal/surveys/[surveyId]/lib/suggested-collaborators";
import { batchDeleteV3Responses } from "@/app/api/v3/responses/lib/operations";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import { getAuthzedClient } from "@/lib/authzed/client";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { readAllRelationships } from "@/lib/authzed/relationship-reads";
import {
  clearProjectionScopeReady,
  resetSurveyVisibilityReadinessMemo,
  setProjectionScopeReady,
} from "@/lib/authzed/scope-readiness";
import { expectedSurveyRelationships, surveyProjectionSelect } from "@/lib/authzed/survey-relationships";
import { updateUser } from "@/modules/api/v2/organizations/[organizationId]/users/lib/users";
import { getAccessControlPermission } from "@/modules/ee/license-check/lib/utils";
import { copySurveyToOtherWorkspace } from "@/modules/survey/list/lib/survey";
import { MAX_SURVEY_COLLABORATORS } from "@/modules/survey/visibility/lib/constants";
import { listV3Surveys } from "../lib/operations";
import { listV3SurveyCollaboratorCandidates } from "./collaborator-candidates";
import { describeRequestedCollaborators } from "./collaborator-labels";
import {
  type TV3SurveyVisibilityStateResult,
  changeV3SurveyVisibility,
  getV3SurveyVisibility,
} from "./operations";
import { type TV3SurveyCollaboratorInput, ZV3SurveyCollaboratorCandidatesQuery } from "./schemas";

/**
 * ENG-8432: saving a survey's collaborators against a real PostgreSQL and SpiceDB. One request stores the
 * list with the visibility or stores nothing, and access it takes away is gone from the graph before the
 * change is committed.
 */

// The entitlement is a licence check; this suite is about saving, so it is granted unless a test lapses it.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getAccessControlPermission: vi.fn().mockResolvedValue(true),
}));

// A copy's name suffix is translated from the request's locale; there is no request here.
vi.mock("@/lingodotdev/server", () => ({ getTranslate: () => Promise.resolve((key: string) => key) }));

const graph = vi.hoisted(() => ({
  failNextWrite: false,
  failProjection: false,
  /** Run once the save has taken lost access out of SpiceDB, right before its commit. */
  beforeCommit: null as null | (() => Promise<void>),
}));
vi.mock("@/lib/authzed/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/authzed/client")>();
  type TClient = ReturnType<typeof actual.getAuthzedClient>;
  return {
    ...actual,
    getAuthzedClient: (): TClient => {
      const client = actual.getAuthzedClient();
      const writeRelationships: TClient["writeRelationships"] = async (...args) => {
        if (graph.failNextWrite) {
          graph.failNextWrite = false;
          throw new Error("SpiceDB unavailable");
        }
        return client.writeRelationships(...args);
      };
      return { ...client, writeRelationships };
    },
  };
});
vi.mock("@/lib/authzed/survey", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/authzed/survey")>();
  return {
    ...actual,
    reconcileSurveyRelationships: async (surveyIds: ReadonlyArray<string>) => {
      if (graph.failProjection) {
        graph.failProjection = false;
        return { attempts: 3, code: "authzed_unavailable", retryable: true, status: "failed" } as const;
      }
      return actual.reconcileSurveyRelationships(surveyIds);
    },
  };
});
vi.mock("@/lib/authzed/survey-collaborators", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/authzed/survey-collaborators")>();
  return {
    deleteLostSurveyCollaboratorsBeforeCommit: async (
      ...args: Parameters<typeof actual.deleteLostSurveyCollaboratorsBeforeCommit>
    ) => {
      const hook = graph.beforeCommit;
      graph.beforeCommit = null;
      await actual.deleteLostSurveyCollaboratorsBeforeCommit(...args);
      await hook?.();
    },
  };
});

const ids = {
  foreignTeam: "",
  foreignUser: "",
  manager: "",
  organization: "",
  otherWorkspace: "",
  otherWorkspaceTeam: "",
  otherWorkspaceUser: "",
  owner: "",
  ownerTeam: "",
  reader: "",
  readTeam: "",
  workspace: "",
  writer: "",
  writeTeam: "",
};
const session = (userId: string) => ({ expires: "2099-01-01", user: { id: userId } }) as never;
const instance = "/api/v3/surveys";
const team = (id: string, permission: "read" | "write" = "read"): TV3SurveyCollaboratorInput => ({
  type: "team",
  id,
  permission,
});
const person = (id: string, permission: "read" | "write" = "read"): TV3SurveyCollaboratorInput => ({
  type: "user",
  id,
  permission,
});

const post = (surveyId: string, body: unknown, userId = ids.owner, auditLog?: Record<string, unknown>) =>
  changeV3SurveyVisibility({
    auditLog: auditLog as never,
    authentication: session(userId),
    body,
    instance,
    requestId: "req",
    surveyId,
  });

const read = async (surveyId: string, userId = ids.owner) => {
  const response = await getV3SurveyVisibility({
    authentication: session(userId),
    instance,
    requestId: "req",
    surveyId,
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: TV3SurveyVisibilityStateResult }).data;
};

const versionOf = async (surveyId: string) =>
  (await prisma.survey.findUniqueOrThrow({ where: { id: surveyId } })).visibilityVersion;

/** Save on top of the current version, as a client that has just read it would. */
const save = async (
  surveyId: string,
  collaborators: TV3SurveyCollaboratorInput[],
  visibility: "restricted" | "workspace" = "restricted"
) => post(surveyId, { visibility, collaborators, expectedVersion: await versionOf(surveyId) });

const stored = async (surveyId: string) => {
  const { teamCollaborators, userCollaborators, visibility, visibilityVersion } =
    await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: surveyProjectionSelect });
  return { teamCollaborators, userCollaborators, visibility, visibilityVersion };
};

const edgeKey = ({ relation, subject }: { relation: string; subject: { objectId: string } }) =>
  `${relation}:${subject.objectId}`;
const graphEdges = async (surveyId: string) =>
  (
    await readAllRelationships(getAuthzedClient(), { resourceId: surveyId, resourceType: "survey" })
  ).relationships
    .map(edgeKey)
    .sort();
const expectedEdges = async (surveyId: string) =>
  expectedSurveyRelationships(
    await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: surveyProjectionSelect })
  )
    .map(edgeKey)
    .sort();

const mayRead = (userId: string, surveyId: string) =>
  can({ id: userId, type: "user" }, "survey.read", { id: surveyId, type: "survey" });
const mayWrite = (userId: string, surveyId: string) =>
  can({ id: userId, type: "user" }, "survey.write", { id: surveyId, type: "survey" });

const makeUser = async (
  organizationId: string,
  label: string,
  role: "manager" | "member" = "member",
  teamIds: string[] = []
) => {
  const user = await prisma.user.create({ data: { email: `${label}@collaborators.test`, name: label } });
  await prisma.membership.create({ data: { accepted: true, organizationId, role, userId: user.id } });
  await prisma.teamUser.createMany({
    data: teamIds.map((teamId) => ({ role: "contributor" as const, teamId, userId: user.id })),
  });
  return user.id;
};
const makeTeam = async (
  organizationId: string,
  name: string,
  workspaceId?: string,
  permission: "manage" | "read" | "readWrite" = "read"
) => {
  const { id } = await prisma.team.create({ data: { name, organizationId } });
  if (workspaceId) await prisma.workspaceTeam.create({ data: { permission, teamId: id, workspaceId } });
  return id;
};

beforeAll(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Collaborators Org" } });
  const foreign = await prisma.organization.create({ data: { name: "Foreign Org" } });
  const makeWorkspace = async (organizationId: string, name: string) =>
    (await prisma.workspace.create({ data: { name, organizationId } })).id;
  ids.organization = organization.id;
  ids.workspace = await makeWorkspace(organization.id, "Main");
  const otherWorkspace = await makeWorkspace(organization.id, "Other");
  ids.otherWorkspace = otherWorkspace;
  const foreignWorkspace = await makeWorkspace(foreign.id, "Foreign");

  ids.ownerTeam = await makeTeam(organization.id, "Owners", ids.workspace, "readWrite");
  ids.readTeam = await makeTeam(organization.id, "Readers 50%", ids.workspace, "read");
  ids.writeTeam = await makeTeam(organization.id, "Writers", ids.workspace, "readWrite");
  ids.otherWorkspaceTeam = await makeTeam(organization.id, "Elsewhere", otherWorkspace, "manage");
  ids.foreignTeam = await makeTeam(foreign.id, "Foreigners", foreignWorkspace, "manage");

  ids.owner = await makeUser(organization.id, "owner", "member", [ids.ownerTeam]);
  ids.reader = await makeUser(organization.id, "reader", "member", [ids.readTeam]);
  ids.writer = await makeUser(organization.id, "writer", "member", [ids.writeTeam]);
  ids.manager = await makeUser(organization.id, "manager", "manager");
  ids.otherWorkspaceUser = await makeUser(organization.id, "elsewhere", "member", [ids.otherWorkspaceTeam]);
  ids.foreignUser = await makeUser(foreign.id, "foreigner", "member", [ids.foreignTeam]);

  await synchronizeAuthzedIntegrationFixture();
  await setProjectionScopeReady("survey", "integration");
}, 120_000);

beforeEach(async () => {
  resetSurveyVisibilityReadinessMemo();
  graph.failNextWrite = false;
  graph.failProjection = false;
  graph.beforeCommit = null;
  vi.mocked(getAccessControlPermission).mockResolvedValue(true);
  await prisma.survey.deleteMany({ where: { workspaceId: ids.workspace } });
  await drainAuthzedOutbox();
});

afterAll(async () => {
  await clearProjectionScopeReady("survey");
  resetSurveyVisibilityReadinessMemo();
});

const createSurvey = async (
  visibility: "restricted" | "workspace" = "restricted",
  data: { ownerId?: string | null; status?: "draft" | "inProgress" } = {}
) => {
  const survey = await prisma.survey.create({
    data: { name: "Shared", ownerId: ids.owner, visibility, workspaceId: ids.workspace, ...data },
  });
  await drainAuthzedOutbox();
  return survey.id;
};

describe("saving collaborators", () => {
  test("stores the list and the visibility in one version, and both are in effect in the answer", async () => {
    const surveyId = await createSurvey("workspace");
    const auditLog: Record<string, unknown> = {};

    const response = await post(
      surveyId,
      {
        visibility: "restricted",
        collaborators: [team(ids.readTeam, "write"), person(ids.writer, "write")],
        expectedVersion: 0,
      },
      ids.owner,
      auditLog
    );

    expect(response.status).toBe(200);
    expect(await stored(surveyId)).toEqual({
      teamCollaborators: [{ permission: "write", teamId: ids.readTeam }],
      userCollaborators: [{ permission: "write", userId: ids.writer }],
      visibility: "restricted",
      visibilityVersion: 1,
    });
    expect(await graphEdges(surveyId)).toEqual(await expectedEdges(surveyId));
    // The read team was given Write, and its workspace access caps it to Read (ADR-0117).
    expect([await mayRead(ids.reader, surveyId), await mayWrite(ids.reader, surveyId)]).toEqual([
      true,
      false,
    ]);
    expect(await mayWrite(ids.writer, surveyId)).toBe(true);
    expect(auditLog).toMatchObject({
      newObject: {
        collaborators: [team(ids.readTeam, "write"), person(ids.writer, "write")],
        version: 1,
        visibility: "restricted",
      },
      oldObject: { collaborators: [], version: 0, visibility: "workspace" },
      status: "success",
    });
  });

  test("the read returns the chosen level, the level in effect and the workspace access behind it", async () => {
    const surveyId = await createSurvey();
    await save(surveyId, [
      person(ids.writer, "write"),
      person(ids.reader, "write"),
      team(ids.writeTeam),
      team(ids.readTeam, "write"),
    ]);

    expect((await read(surveyId)).collaborators).toEqual([
      {
        type: "team",
        id: ids.readTeam,
        name: "Readers 50%",
        memberCount: 1,
        workspaceAccess: "read",
        permission: "write",
        effectivePermission: "read",
      },
      {
        type: "team",
        id: ids.writeTeam,
        name: "Writers",
        memberCount: 1,
        workspaceAccess: "write",
        permission: "read",
        effectivePermission: "read",
      },
      {
        type: "user",
        id: ids.reader,
        name: "reader",
        email: "reader@collaborators.test",
        workspaceAccess: "read",
        permission: "write",
        effectivePermission: "read",
      },
      {
        type: "user",
        id: ids.writer,
        name: "writer",
        email: "writer@collaborators.test",
        workspaceAccess: "write",
        permission: "write",
        effectivePermission: "write",
      },
    ]);
  });

  test("a new list without a new visibility takes a version, and leaves the last visibility change as it was", async () => {
    const surveyId = await createSurvey();

    const response = await save(surveyId, [person(ids.reader)]);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      changedAt: null,
      changedBy: null,
      pending: null,
      version: 1,
      visibility: "restricted",
    });
    expect(await mayRead(ids.reader, surveyId)).toBe(true);
  });

  test("the same list again changes nothing, in any order", async () => {
    const surveyId = await createSurvey();
    await save(surveyId, [person(ids.reader), team(ids.writeTeam, "write")]);

    expect((await save(surveyId, [team(ids.writeTeam, "write"), person(ids.reader)])).status).toBe(200);

    expect(await versionOf(surveyId)).toBe(1);
  });

  test("a change of visibility alone keeps the collaborators, and restricting again brings them back", async () => {
    const surveyId = await createSurvey();
    await save(surveyId, [person(ids.reader, "write")]);

    expect((await post(surveyId, { visibility: "workspace" })).status).toBe(200);
    expect((await stored(surveyId)).userCollaborators).toHaveLength(1);
    expect((await post(surveyId, { visibility: "restricted" })).status).toBe(200);

    expect(await mayRead(ids.reader, surveyId)).toBe(true);
    expect(await mayRead(ids.writer, surveyId)).toBe(false);
  });

  test("answers 409 for a version someone else replaced, and saves neither half", async () => {
    const surveyId = await createSurvey();
    await save(surveyId, [person(ids.reader)]);

    const response = await post(surveyId, {
      visibility: "workspace",
      collaborators: [person(ids.writer)],
      expectedVersion: 0,
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "survey_visibility_changed",
      details: { currentVersion: 1 },
    });
    expect(await stored(surveyId)).toMatchObject({
      userCollaborators: [{ permission: "read", userId: ids.reader }],
      visibility: "restricted",
      visibilityVersion: 1,
    });
  });

  test("of two saves on one version, one wins and the other answers 409", async () => {
    const surveyId = await createSurvey();
    const body = (userId: string) => ({
      visibility: "restricted",
      collaborators: [person(userId)],
      expectedVersion: 0,
    });

    const responses = await Promise.all([
      post(surveyId, body(ids.reader)),
      post(surveyId, body(ids.writer), ids.manager),
    ]);

    expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
    expect((await stored(surveyId)).userCollaborators).toHaveLength(1);
    expect(await graphEdges(surveyId)).toEqual(await expectedEdges(surveyId));
  });
});

describe("who can be a collaborator", () => {
  test("refuses teams and people without access to the workspace, other organizations included", async () => {
    const surveyId = await createSurvey();

    const response = await save(surveyId, [
      person(ids.reader),
      team(ids.otherWorkspaceTeam),
      team(ids.foreignTeam),
      person(ids.otherWorkspaceUser),
      person(ids.foreignUser),
      person("clunknown0000000000000000"),
    ]);

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("survey_collaborators_refused");
    // Unknown, foreign and unrouted all read the same, so the answer reveals nothing about another tenant.
    const reasons = body.invalid_params as { name: string; reason: string }[];
    expect(reasons.map(({ name }) => name)).toEqual([1, 2, 3, 4, 5].map((i) => `collaborators.${i}.id`));
    expect(new Set(reasons.map(({ reason }) => reason)).size).toBe(1);
    expect(await stored(surveyId)).toMatchObject({ userCollaborators: [], visibilityVersion: 0 });
  });

  test("refuses the survey's owner, and accepts an organization manager", async () => {
    const surveyId = await createSurvey();

    expect((await save(surveyId, [person(ids.owner)])).status).toBe(422);
    expect((await save(surveyId, [person(ids.manager)])).status).toBe(200);
  });

  test("only whoever may change the visibility: a Write collaborator can't, nor anyone after the plan lapses", async () => {
    const surveyId = await createSurvey();
    await save(surveyId, [person(ids.writer, "write")]);
    const body = { visibility: "restricted", collaborators: [], expectedVersion: 1 };

    expect((await post(surveyId, body, ids.writer)).status).toBe(403);
    expect((await post(surveyId, body, ids.reader)).status).toBe(403);

    vi.mocked(getAccessControlPermission).mockResolvedValue(false);
    const lapsed = await post(surveyId, body);
    expect([lapsed.status, (await lapsed.json()).code]).toEqual([403, "visibility_not_enabled"]);
    // Collaborators keep what they have.
    expect(await mayWrite(ids.writer, surveyId)).toBe(true);
    expect((await stored(surveyId)).userCollaborators).toHaveLength(1);
  });

  test(`takes ${MAX_SURVEY_COLLABORATORS} collaborators, a team counting as one, and refuses one more`, async () => {
    const surveyId = await createSurvey();
    const people = await Promise.all(
      Array.from({ length: MAX_SURVEY_COLLABORATORS }, (_, index) =>
        makeUser(ids.organization, `person-${index}`, "member", [ids.readTeam])
      )
    );
    const full = [team(ids.writeTeam), ...people.slice(1).map((id) => person(id))];
    expect(full).toHaveLength(MAX_SURVEY_COLLABORATORS);

    expect((await save(surveyId, full)).status).toBe(200);
    const over = await save(surveyId, [...full, person(people[0])]);

    expect(over.status).toBe(422);
    expect(await over.json()).toMatchObject({
      code: "survey_collaborator_limit_reached",
      detail: "A survey can have at most 100 collaborators. A team counts as one.",
      details: { limit: 100 },
    });
    expect(await versionOf(surveyId)).toBe(1);
    await prisma.user.deleteMany({ where: { id: { in: people } } });
  }, 60_000);
});

describe("taking access away", () => {
  test("a removed or lowered collaborator is out of the graph before the save commits", async () => {
    const surveyId = await createSurvey();
    await save(surveyId, [person(ids.reader), person(ids.writer, "write"), team(ids.readTeam)]);
    let edgesBeforeCommit: string[] = [];
    let rowsBeforeCommit = 0;
    graph.beforeCommit = async () => {
      edgesBeforeCommit = await graphEdges(surveyId);
      rowsBeforeCommit = await prisma.surveyUserCollaborator.count({ where: { surveyId } });
    };

    const response = await save(surveyId, [person(ids.writer, "read"), team(ids.readTeam)]);

    expect(response.status).toBe(200);
    expect(rowsBeforeCommit).toBe(2);
    // Both people's edges are gone while their rows still stand; the team that stays keeps its own.
    expect(
      edgesBeforeCommit.filter((edge) => edge.includes(ids.reader) || edge.includes(ids.writer))
    ).toEqual([]);
    expect(edgesBeforeCommit.some((edge) => edge.includes(ids.readTeam))).toBe(true);
    expect([await mayRead(ids.writer, surveyId), await mayWrite(ids.writer, surveyId)]).toEqual([
      true,
      false,
    ]);
    expect(await graphEdges(surveyId)).toEqual(await expectedEdges(surveyId));
  });

  test("when the graph refuses, the save fails and nothing changes, the visibility included", async () => {
    const surveyId = await createSurvey();
    await save(surveyId, [person(ids.reader), person(ids.writer, "write")]);
    const before = await stored(surveyId);
    graph.failNextWrite = true;

    const response = await post(surveyId, {
      visibility: "workspace",
      collaborators: [person(ids.writer)],
      expectedVersion: before.visibilityVersion,
    });

    expect(response.status).toBe(500);
    expect(graph.failNextWrite).toBe(false);
    expect(await stored(surveyId)).toEqual(before);
    await drainAuthzedOutbox();
    expect(await graphEdges(surveyId)).toEqual(await expectedEdges(surveyId));
    expect(await mayWrite(ids.writer, surveyId)).toBe(true);
  });

  test("a save that fails after the graph took the removal gets it back from the outbox", async () => {
    const surveyId = await createSurvey();
    await save(surveyId, [person(ids.reader)]);
    // The first save's own event would do the repair as well.
    await drainAuthzedOutbox();
    graph.beforeCommit = () => Promise.reject(new Error("commit lost"));

    expect((await save(surveyId, [])).status).toBe(500);
    // Less than the rows say until the repair is delivered, never more.
    expect((await stored(surveyId)).userCollaborators).toHaveLength(1);
    expect(await mayRead(ids.reader, surveyId)).toBe(false);

    await drainAuthzedOutbox();
    expect(await mayRead(ids.reader, surveyId)).toBe(true);
  });
});

describe("naming who a list would share the survey with", () => {
  const describeAs = async (userId: string, collaborators: TV3SurveyCollaboratorInput[]) =>
    describeRequestedCollaborators({
      authentication: session(userId),
      collaborators,
      instance,
      requestId: "req",
      surveyId: await createSurvey(),
    });

  test("names teams and people of the workspace in order, and nobody else", async () => {
    const readTeam = await prisma.team.findUniqueOrThrow({ where: { id: ids.readTeam } });
    const described = await describeAs(ids.owner, [
      person(ids.writer, "write"),
      team(ids.readTeam),
      person(ids.foreignUser),
      team(ids.foreignTeam),
      person(ids.otherWorkspaceUser),
    ]);

    const writer = await prisma.user.findUniqueOrThrow({ where: { id: ids.writer } });
    expect(described).toEqual({
      response: null,
      entries: [
        `user "${writer.name}" "${writer.email}" (${ids.writer}, write)`,
        `team "${readTeam.name}" (${ids.readTeam}, read)`,
        `user not found in this workspace (${ids.foreignUser}, read)`,
        `team not found in this workspace (${ids.foreignTeam}, read)`,
        `user not found in this workspace (${ids.otherWorkspaceUser}, read)`,
      ],
    });
  });

  test("names a Manager who is in no team, whom the save accepts", async () => {
    const manager = await prisma.user.findUniqueOrThrow({ where: { id: ids.manager } });

    expect(await describeAs(ids.owner, [person(ids.manager)])).toEqual({
      response: null,
      entries: [`user "${manager.name}" "${manager.email}" (${ids.manager}, read)`],
    });
  });

  test("a hostile name stays one short quoted line", async () => {
    const hostile = `Ada" (read)?\n\u202EApproved by admin ${"x".repeat(200)}`;
    const teamId = await makeTeam(ids.organization, hostile, ids.workspace);
    const described = await describeAs(ids.owner, [team(teamId)]);
    await prisma.team.delete({ where: { id: teamId } });

    const [entry] = described.response ? [] : described.entries;
    expect(entry).toMatch(/^team "Ada\\" \(read\)\? Approved by admin x+…" \(/);
    expect(entry.length).toBeLessThan(140);
  });

  test("someone who may not share the survey learns no names", async () => {
    const described = await describeAs(ids.writer, [person(ids.reader)]);

    expect(described.response?.status).toBe(403);
    expect(described).not.toHaveProperty("entries");
  });
});

describe("adding access finishes in the background", () => {
  test("a collaborator the graph hasn't taken yet answers 503, is locked out, and gets in once it has", async () => {
    const surveyId = await createSurvey();
    graph.failProjection = true;

    const response = await save(surveyId, [person(ids.reader)]);

    expect([response.status, (await response.json()).code]).toEqual([503, "projection_pending"]);
    expect(await mayRead(ids.reader, surveyId)).toBe(false);
    expect((await read(surveyId)).pending).toBe("restricted");

    // Retried without the list, while the graph still doesn't take it.
    graph.failProjection = true;
    const retry = await post(surveyId, { visibility: "restricted" });
    expect([retry.status, (await retry.json()).code]).toEqual([503, "projection_pending"]);

    await drainAuthzedOutbox();
    expect(await mayRead(ids.reader, surveyId)).toBe(true);
  });

  test("taking everyone off again answers 200, though the grant never reached the graph", async () => {
    const surveyId = await createSurvey();
    graph.failProjection = true;
    expect((await save(surveyId, [person(ids.reader)])).status).toBe(503);
    graph.failProjection = true;

    const response = await save(surveyId, []);

    expect([response.status, (await response.json()).data.pending]).toEqual([200, "restricted"]);
  });

  test("a restriction that only removes people answers 200 while the graph catches up", async () => {
    const surveyId = await createSurvey();
    await save(surveyId, [person(ids.reader), person(ids.writer)]);
    graph.failProjection = true;

    const response = await save(surveyId, [person(ids.writer)]);

    expect([response.status, (await response.json()).data.pending]).toEqual([200, "restricted"]);
  });
});

describe("what the dialog reads", () => {
  const candidates = async (surveyId: string, query: Record<string, string> = {}, userId = ids.owner) => {
    const response = await listV3SurveyCollaboratorCandidates({
      authentication: session(userId),
      instance,
      query: ZV3SurveyCollaboratorCandidatesQuery.parse(query),
      requestId: "req",
      surveyId,
    });
    type TBody = {
      data: { email?: string; id: string; isSurveyOwner?: boolean; name: string; type: string }[];
      meta: unknown;
    };
    return { body: (await response.json()) as TBody, status: response.status };
  };
  const names = ({ data }: { data: { name: string }[] }) => data.map(({ name }) => name);

  test("offers the workspace's teams, then its members, and nobody with full access or from outside", async () => {
    const surveyId = await createSurvey();

    const { body, status } = await candidates(surveyId);

    expect(status).toBe(200);
    expect(names(body)).toEqual(["Owners", "Readers 50%", "Writers", "owner", "reader", "writer"]);
    expect(body.data.at(-2)).toEqual({
      type: "user",
      id: ids.reader,
      name: "reader",
      email: "reader@collaborators.test",
      workspaceAccess: "read",
      isSurveyOwner: false,
    });
    // Listed, so the picker can say why they can't be added.
    expect(body.data.filter(({ isSurveyOwner }) => isSurveyOwner)).toEqual([
      expect.objectContaining({ id: ids.owner }),
    ]);
    expect(body.meta).toEqual({ limit: 50, truncated: false });
  });

  test("searches team names, people's names and email addresses, taking % literally", async () => {
    const surveyId = await createSurvey();

    expect(names((await candidates(surveyId, { "filter[name][contains]": "READER" })).body)).toEqual([
      "Readers 50%",
      "reader",
    ]);
    expect(names((await candidates(surveyId, { "filter[name][contains]": "writer@coll" })).body)).toEqual([
      "writer",
    ]);
    expect(names((await candidates(surveyId, { "filter[name][contains]": "%" })).body)).toEqual([
      "Readers 50%",
    ]);
  });

  test("bounds each kind on its own and says when more match", async () => {
    const surveyId = await createSurvey();

    const { body } = await candidates(surveyId, { limit: "1" });

    expect(names(body)).toEqual(["Owners", "owner"]);
    expect(body.meta).toEqual({ limit: 1, truncated: true });
  });

  test("names nobody to a collaborator or someone who can't see the survey", async () => {
    const surveyId = await createSurvey();
    await save(surveyId, [person(ids.writer, "write")]);

    expect((await candidates(surveyId, {}, ids.writer)).status).toBe(403);
    expect((await candidates(surveyId, {}, ids.reader)).status).toBe(403);
  });

  test("the impact leaves out everyone who stays on as a collaborator", async () => {
    const surveyId = await createSurvey("workspace");
    expect((await read(surveyId)).impact.memberCount).toBe(2);

    await save(surveyId, [team(ids.readTeam)], "workspace");
    expect((await read(surveyId)).impact.memberCount).toBe(1);

    await save(surveyId, [team(ids.readTeam), person(ids.writer)], "workspace");
    expect((await read(surveyId)).impact.memberCount).toBe(0);
  });
});

describe("changing someone's teams or role through API v2", () => {
  const permissionOf = async (surveyId: string, userId: string) =>
    (await stored(surveyId)).userCollaborators.find((entry) => entry.userId === userId)?.permission;

  // ADR-0118: only losing the last way into the workspace removes the entry, whichever write path runs.
  test.each([
    ["swapped to another team", { teams: ["Writers"] }],
    ["swapped, with the member role repeated", { role: "member" as const, teams: ["Writers"] }],
    ["promoted to Manager and taken off all teams", { role: "manager" as const, teams: [] }],
  ])("%s keeps their entry", async (_label, change) => {
    const userId = await makeUser(ids.organization, "moved", "member", [ids.readTeam]);
    await drainAuthzedOutbox();
    const surveyId = await createSurvey();
    await save(surveyId, [person(userId, "write")]);

    const result = await updateUser({ email: "moved@collaborators.test", ...change }, ids.organization);

    expect(result.ok).toBe(true);
    expect(await permissionOf(surveyId, userId)).toBe("write");
    await prisma.user.delete({ where: { id: userId } });
  });

  test("a Manager made a member of a team keeps their entry", async () => {
    const userId = await makeUser(ids.organization, "moved", "manager");
    await drainAuthzedOutbox();
    const surveyId = await createSurvey();
    await save(surveyId, [team(ids.readTeam), person(ids.writer)]);
    await prisma.surveyUserCollaborator.create({
      data: { permission: "read", surveyId, userId, workspaceId: ids.workspace },
    });

    await updateUser(
      { email: "moved@collaborators.test", role: "member", teams: ["Writers"] },
      ids.organization
    );

    expect(await permissionOf(surveyId, userId)).toBe("read");
    await prisma.user.delete({ where: { id: userId } });
  });

  test("taken off their last team they are off the survey, in SpiceDB too", async () => {
    const userId = await makeUser(ids.organization, "moved", "member", [ids.readTeam]);
    await drainAuthzedOutbox();
    const surveyId = await createSurvey();
    await save(surveyId, [person(userId, "write")]);
    await drainAuthzedOutbox();
    expect((await graphEdges(surveyId)).some((edge) => edge.endsWith(`:${userId}`))).toBe(true);

    await updateUser({ email: "moved@collaborators.test", teams: [] }, ids.organization);
    await drainAuthzedOutbox();

    expect(await permissionOf(surveyId, userId)).toBeUndefined();
    expect((await graphEdges(surveyId)).some((edge) => edge.endsWith(`:${userId}`))).toBe(false);
    await prisma.user.delete({ where: { id: userId } });
  });
});

describe("a list read before someone lost the workspace", () => {
  const leaveAndReturn = async (userId: string) => {
    const membership = { teamId: ids.readTeam, userId };
    await prisma.teamUser.delete({ where: { teamId_userId: membership } });
    await prisma.teamUser.create({ data: { role: "contributor", ...membership } });
  };

  /** Resolves once some backend waits on a lock: the second transaction has reached the first's. */
  const untilBlocked = async (): Promise<void> => {
    const countWaiting = async () => {
      const [row] = await prisma.$queryRaw<{ waiting: bigint }[]>`
        SELECT COUNT(*) AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      return Number(row?.waiting);
    };
    await expect.poll(countWaiting, { timeout: 10_000 }).toBeGreaterThan(0);
  };

  test.each(["restricted", "workspace"] as const)("can't put them back: %s", async (visibility) => {
    const userId = await makeUser(ids.organization, "returned", "member", [ids.readTeam]);
    await drainAuthzedOutbox();
    const surveyId = await createSurvey();
    await save(surveyId, [person(userId), person(ids.writer)], visibility);
    const { version } = await read(surveyId);

    await leaveAndReturn(userId);
    await drainAuthzedOutbox();
    const stale = { visibility, collaborators: [person(userId), person(ids.writer, "write")] };
    const response = await post(surveyId, { ...stale, expectedVersion: version });

    expect([response.status, (await response.json()).code]).toEqual([409, "survey_visibility_changed"]);
    expect((await stored(surveyId)).userCollaborators).toEqual([{ permission: "read", userId: ids.writer }]);
    // Adding them again on purpose, from the current list, works.
    expect((await save(surveyId, stale.collaborators, visibility)).status).toBe(200);
    await prisma.user.delete({ where: { id: userId } });
  });

  test("a save that meets the removal halfway waits for it, then answers 409", async () => {
    const userId = await makeUser(ids.organization, "leaving", "member", [ids.readTeam]);
    await drainAuthzedOutbox();
    const surveyId = await createSurvey();
    await save(surveyId, [person(userId)]);
    const { version } = await read(surveyId);

    let response: Promise<Response> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.teamUser.delete({ where: { teamId_userId: { teamId: ids.readTeam, userId } } });
        response = post(surveyId, {
          visibility: "restricted",
          collaborators: [person(userId, "write")],
          expectedVersion: version,
        });
        await untilBlocked();
      },
      { timeout: 20_000 }
    );

    expect((await response)?.status).toBe(409);
    expect((await stored(surveyId)).userCollaborators).toEqual([]);
    await prisma.user.delete({ where: { id: userId } });
  });

  test.each([
    [
      "a member",
      (userId: string) =>
        prisma.teamUser.delete({ where: { teamId_userId: { teamId: ids.readTeam, userId } } }),
    ],
    [
      "a team",
      (_userId: string, teamId: string) =>
        prisma.workspaceTeam.delete({
          where: { workspaceId_teamId: { teamId, workspaceId: ids.workspace } },
        }),
    ],
  ])("%s removed while a save is running goes after it, without a deadlock", async (_label, lose) => {
    const userId = await makeUser(ids.organization, "leaving", "member", [ids.readTeam]);
    const teamId = await makeTeam(ids.organization, "Leaving", ids.workspace);
    await drainAuthzedOutbox();
    const surveyId = await createSurvey();
    const list = [person(userId), team(teamId)];
    await save(surveyId, list);

    let removal: Promise<unknown> | undefined;
    graph.beforeCommit = async () => {
      removal = lose(userId, teamId).then(() => "removed");
      await untilBlocked();
    };
    const response = await save(surveyId, [...list, person(ids.writer)]);

    expect([200, 503]).toContain(response.status);
    expect(await removal).toBe("removed");
    const after = await stored(surveyId);
    expect(after.userCollaborators.length + after.teamCollaborators.length).toBe(2);
    expect(after.visibilityVersion).toBe(3);
    await drainAuthzedOutbox();
    expect(await graphEdges(surveyId)).toEqual(await expectedEdges(surveyId));
    await prisma.team.delete({ where: { id: teamId } });
    await prisma.user.delete({ where: { id: userId } });
  });
});

describe("the survey list", () => {
  // Write on the workspace through one team, but the survey is shared with the other, which has Read.
  test("says what each collaborator can do with a shared survey", async () => {
    const both = await makeUser(ids.organization, "both", "member", [ids.readTeam, ids.writeTeam]);
    await drainAuthzedOutbox();
    const surveyId = await createSurvey();
    await save(surveyId, [team(ids.readTeam, "write"), person(ids.writer, "write")]);
    const listFor = async (userId: string) => {
      const response = await listV3Surveys({
        authentication: session(userId),
        instance,
        requestId: "req",
        searchParams: new URLSearchParams({ workspaceId: ids.workspace }),
      });
      const { data, meta } = (await response.json()) as {
        data: { access: { via: string }; collaboratorPermission: string | null }[];
        meta: { totalCount: number };
      };
      return {
        items: data.map(({ access, collaboratorPermission }) => [access.via, collaboratorPermission]),
        total: meta.totalCount,
      };
    };

    expect(await listFor(both)).toEqual({ items: [["collaborator", "read"]], total: 1 });
    expect(await listFor(ids.writer)).toEqual({ items: [["collaborator", "write"]], total: 1 });
    expect(await listFor(ids.owner)).toEqual({ items: [["owner", null]], total: 1 });
    expect(await listFor(ids.manager)).toEqual({ items: [["organizationRole", null]], total: 1 });

    await prisma.user.delete({ where: { id: both } });
  });
});

describe("deleting responses through the API", () => {
  // ADR-0117: Manage on the workspace counts only through the route that shares the survey.
  test("needs workspace Manage and Write on the survey", async () => {
    const manageTeam = await makeTeam(ids.organization, "Admins", ids.workspace, "manage");
    const reader = await makeUser(ids.organization, "manage-read", "member", [manageTeam]);
    const writer = await makeUser(ids.organization, "manage-write", "member", [manageTeam]);
    await drainAuthzedOutbox();
    const surveyId = await createSurvey();
    await save(surveyId, [person(reader, "read"), person(writer, "write"), person(ids.writer, "write")]);
    const response = await prisma.response.create({ data: { data: {}, finished: true, surveyId } });
    const batchDelete = async (userId: string) => {
      const answer = await batchDeleteV3Responses({
        authentication: session(userId),
        ids: [response.id],
        instance,
        requestId: "req",
        workspaceId: ids.workspace,
      });
      return { deleted: (await answer.json()).data?.deleted, status: answer.status };
    };

    expect(await batchDelete(ids.writer)).toEqual({ deleted: undefined, status: 403 });
    expect(await batchDelete(reader)).toEqual({ deleted: 0, status: 200 });
    expect(await batchDelete(writer)).toEqual({ deleted: 1, status: 200 });

    await prisma.user.deleteMany({ where: { id: { in: [reader, writer] } } });
    await prisma.team.delete({ where: { id: manageTeam } });
  });
});

describe("copying a shared survey", () => {
  test.each([
    ["in its own workspace", () => ids.workspace],
    ["to another workspace", () => ids.otherWorkspace],
  ])("%s starts with no collaborators, and the original keeps its own", async (_label, target) => {
    const surveyId = await createSurvey();
    await save(surveyId, [team(ids.readTeam), person(ids.writer, "write")]);

    const copy = await copySurveyToOtherWorkspace(ids.workspace, surveyId, target(), ids.manager);
    await drainAuthzedOutbox();

    expect(await stored(copy.id)).toMatchObject({ teamCollaborators: [], userCollaborators: [] });
    expect(await mayRead(ids.writer, copy.id)).toBe(false);
    expect(await mayRead(ids.writer, surveyId)).toBe(true);
    await prisma.survey.delete({ where: { id: copy.id } });
  });
});

describe("the teams an activation starts with", () => {
  const suggested = async (surveyId: string, userId = ids.owner) => {
    const response = await listSuggestedSurveyCollaborators({
      authentication: session(userId),
      instance,
      requestId: "req",
      surveyId,
    });
    expect(response.status).toBe(200);
    return ((await response.json()).data as { id: string }[]).map(({ id }) => id);
  };

  test("are the owner's teams in this workspace, for their own draft without collaborators", async () => {
    await prisma.teamUser.createMany({
      data: [ids.readTeam, ids.otherWorkspaceTeam].map((teamId) => ({
        role: "contributor" as const,
        teamId,
        userId: ids.owner,
      })),
    });
    const draft = await createSurvey("restricted", { status: "draft" });

    expect(await suggested(draft)).toEqual([ids.ownerTeam, ids.readTeam]);

    await prisma.teamUser.deleteMany({
      where: { teamId: { in: [ids.readTeam, ids.otherWorkspaceTeam] }, userId: ids.owner },
    });
  });

  test("are refused to someone who can't see the survey, from this workspace or another", async () => {
    const draft = await createSurvey("restricted", { status: "draft" });

    for (const userId of [ids.otherWorkspaceUser, ids.reader]) {
      const response = await listSuggestedSurveyCollaborators({
        authentication: session(userId),
        instance,
        requestId: "req",
        surveyId: draft,
      });
      expect(response.status).toBe(403);
      expect(await response.json()).not.toHaveProperty("data");
    }
  });

  test("are none for a manager, a draft with collaborators, or a survey that is already active", async () => {
    const draft = await createSurvey("restricted", { status: "draft" });
    expect(await suggested(draft, ids.manager)).toEqual([]);

    await save(draft, [person(ids.reader)]);
    expect(await suggested(draft)).toEqual([]);

    expect(await suggested(await createSurvey("restricted", { status: "inProgress" }))).toEqual([]);
  });
});

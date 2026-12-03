import { createId } from "@paralleldrive/cuid2";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { zContactDirectoryResource, zContactDirectoryTargetedSurveys } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { listV3Workspaces } from "@/app/api/v3/workspaces/lib/operations";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
import { createV3ContactDirectory, getV3ContactDirectory } from "./operations";
import { ZV3CreateContactDirectoryBody } from "./schemas";
import { resolveV3TargetedSurveysViewer } from "./targeted-surveys-viewer";
import {
  linkV3ContactDirectoryWorkspace,
  listV3ContactDirectoryTargetedSurveys,
  unlinkV3ContactDirectoryWorkspace,
} from "./workspace-link-operations";

/**
 * Linking and unlinking a workspace through v3 (ENG-7746, ADR 0063, ADR 0065), and the targeted surveys an
 * unlink cuts off, against real PostgreSQL and SpiceDB, called the way the routes and the MCP tools call
 * them. The rules are the contact directory service's; these prove the v3 layer asks for Contact
 * directories write plus manage on the workspace, and answers the rules with the published problems.
 *
 * Each test makes the directories and workspaces it changes, so no test depends on another's leftovers.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => entitlement.contacts),
}));
// The real viewer, watched: an unlink with a choice can't refuse, so it shouldn't resolve one.
vi.mock("./targeted-surveys-viewer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./targeted-surveys-viewer")>();
  return { ...actual, resolveV3TargetedSurveysViewer: vi.fn(actual.resolveV3TargetedSurveysViewer) };
});
// The audit entries the operations queue; the audit log's own storage is not part of this test.
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: vi.fn(async () => undefined),
}));

type TAccess = { read: boolean; write: boolean };
type TPermission = "read" | "write" | "manage";
type TKey = {
  id: string;
  organizationId: string;
  organizationAccess: { accessControl: TAccess; contactDirectories: TAccess };
  workspaces: { workspaceId: string; permission: TPermission }[];
};

const NONE: TAccess = { read: false, write: false };
const WRITE: TAccess = { read: false, write: true };
const READ: TAccess = { read: true, write: false };

const layout = {
  organizationId: "",
  foreignOrganizationId: "",
  foreignWorkspace: "",
  users: { owner: "", manager: "", member: "", twoOrgOwner: "" },
};

const apiKeyAuth = (key: TKey): TV3Authentication =>
  ({
    type: "apiKey",
    apiKeyId: key.id,
    organizationId: key.organizationId,
    organizationAccess: key.organizationAccess,
    workspacePermissions: key.workspaces.map(({ workspaceId, permission }) => ({
      workspaceId,
      workspaceName: "W",
      permission,
    })),
  }) as never;

const context = (authentication: TV3Authentication, auditLog?: TV3AuditLog) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
  ...(auditLog ? { auditLog } : {}),
});

const owner = () => sessionOf(layout.users.owner);

let counter = 0;
const unique = (prefix: string) => `${prefix} ${++counter}`;

/** A workspace with no directory, projected into SpiceDB so the organization's Owners manage it. */
const createWorkspace = async (name = unique("Workspace"), organizationId = layout.organizationId) => {
  const { id } = await prisma.workspace.create({ data: { name, organizationId }, select: { id: true } });
  await synchronizeAuthzedIntegrationFixture();
  return id;
};

/** A directory with the given workspaces, made through the service as the app makes one. */
const createDirectory = async (workspaceIds: string[] = []) => {
  const response = await createV3ContactDirectory({
    body: ZV3CreateContactDirectoryBody.parse({
      organizationId: layout.organizationId,
      name: unique("Directory"),
      matchingKey: "email",
      workspaceIds,
    }),
    ...context(owner()),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { data: { id: string; updatedAt: string } }).data;
};

const makeKey = async (
  label: string,
  contactDirectories: TAccess,
  workspaces: TKey["workspaces"] = [],
  organizationId = layout.organizationId
): Promise<TKey> => {
  const organizationAccess = { accessControl: NONE, contactDirectories };
  const key = await prisma.apiKey.create({
    data: { hashedKey: `${unique(label)}-hash`, label, organizationId, organizationAccess },
  });
  for (const { workspaceId, permission } of workspaces) {
    await prisma.apiKeyWorkspace.create({ data: { apiKeyId: key.id, permission, workspaceId } });
  }
  await synchronizeAuthzedIntegrationFixture();
  return { id: key.id, organizationId, organizationAccess, workspaces };
};

const link = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  workspaceId: string,
  auditLog?: TV3AuditLog
) => linkV3ContactDirectoryWorkspace({ contactDirectoryId, workspaceId, ...context(auth, auditLog) });

const unlink = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  workspaceId: string,
  targetedSurveys?: "pause" | "keep",
  auditLog?: TV3AuditLog
) =>
  unlinkV3ContactDirectoryWorkspace({
    contactDirectoryId,
    workspaceId,
    query: targetedSurveys ? { targetedSurveys } : {},
    ...context(auth, auditLog),
  });

const targetedSurveysOf = (auth: TV3Authentication, contactDirectoryId: string) =>
  listV3ContactDirectoryTargetedSurveys({ contactDirectoryId, ...context(auth) });

const directoryOf = async (workspaceId: string) =>
  (await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).contactDirectoryId;

const workspaceIdsOf = async (response: Response) =>
  ((await response.clone().json()) as { data: { workspaces: { id: string }[] } }).data.workspaces.map(
    ({ id }) => id
  );

const problemOf = async (response: Response) =>
  (await response.clone().json()) as { code: string; detail: string; details?: Record<string, unknown> };

const filterOn = (contactAttributeKey: string) => [
  {
    id: createId(),
    connector: null,
    resource: {
      id: createId(),
      root: { type: "attribute", contactAttributeKey },
      value: "x",
      qualifier: { operator: "equals" },
    },
  },
];

/** A shared segment with a filter in the directory, and an app survey of the workspace targeted at it. */
const createTargetedSurvey = async (
  workspaceId: string,
  directoryId: string,
  name: string,
  data: { status?: "inProgress" | "paused" | "draft"; publishOn?: Date } = {}
) => {
  const segment = await prisma.segment.create({
    data: {
      title: unique("Segment"),
      isPrivate: false,
      filters: filterOn("email") as never,
      workspaceId,
      directoryId,
    },
    select: { id: true },
  });
  const survey = await prisma.survey.create({
    data: { name, workspaceId, type: "app", status: "inProgress", segmentId: segment.id, ...data },
    select: { id: true },
  });
  return { surveyId: survey.id, segmentId: segment.id };
};

/** ENG-3282: a restricted survey, which only its owner and the organization's Owners and Managers see. */
const restrict = (id: string) =>
  prisma.survey.update({ where: { id }, data: { visibility: "restricted" }, select: { id: true } });

const surveyOf = (id: string) =>
  prisma.survey.findUniqueOrThrow({
    where: { id },
    select: { status: true, publishOn: true, segmentId: true },
  });

const seed = async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Workspace Links Org" } });
  const foreign = await prisma.organization.create({ data: { name: "Foreign Org" } });
  layout.organizationId = organization.id;
  layout.foreignOrganizationId = foreign.id;
  layout.foreignWorkspace = (await createWorkspaceWithContactDirectory(foreign.id, "Foreign")).workspaceId;

  const makeUser = async (
    label: string,
    memberships: { organizationId: string; role: "owner" | "manager" | "member" }[]
  ) => {
    const user = await prisma.user.create({ data: { email: `${label}@workspace-links.test`, name: label } });
    for (const { organizationId, role } of memberships) {
      await prisma.membership.create({ data: { accepted: true, organizationId, role, userId: user.id } });
    }
    return user.id;
  };
  layout.users = {
    owner: await makeUser("owner", [{ organizationId: organization.id, role: "owner" }]),
    manager: await makeUser("manager", [{ organizationId: organization.id, role: "manager" }]),
    member: await makeUser("member", [{ organizationId: organization.id, role: "member" }]),
    twoOrgOwner: await makeUser("two-org-owner", [
      { organizationId: organization.id, role: "owner" },
      { organizationId: foreign.id, role: "owner" },
    ]),
  };

  await synchronizeAuthzedIntegrationFixture();
};

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
  vi.mocked(queueAuditEvent).mockClear();
});

describe("a script gives a new workspace a contact directory with v3 only", () => {
  test("creates a directory, links the workspace, and reads its contactDirectoryId", async () => {
    const workspaceId = await createWorkspace("New workspace");
    const key = await makeKey("provisioner", WRITE, [{ workspaceId, permission: "manage" }]);
    const auth = apiKeyAuth(key);

    const created = await createV3ContactDirectory({
      body: ZV3CreateContactDirectoryBody.parse({
        organizationId: layout.organizationId,
        name: unique("Provisioned"),
        matchingKey: "userId",
      }),
      ...context(auth),
    });
    expect(created.status).toBe(201);
    const { id: contactDirectoryId } = ((await created.json()) as { data: { id: string } }).data;

    const linked = await link(auth, contactDirectoryId, workspaceId);
    expect(linked.status).toBe(200);
    const directory = ((await linked.json()) as { data: unknown }).data;
    expect(zContactDirectoryResource.parse(directory)).toMatchObject({
      id: contactDirectoryId,
      workspaces: [{ id: workspaceId, name: "New workspace" }],
    });

    const workspaces = await listV3Workspaces({ query: { limit: 50 }, ...context(auth) });
    expect(workspaces.status).toBe(200);
    const { data } = (await workspaces.json()) as {
      data: { id: string; contactDirectoryId: string | null }[];
    };
    expect(data).toEqual([expect.objectContaining({ id: workspaceId, contactDirectoryId })]);
  });
});

describe("linking a workspace", () => {
  test("adds it next to the directory's other workspaces, moves updatedAt, and audits before and after", async () => {
    const [kept, joining] = [await createWorkspace(), await createWorkspace()];
    const directory = await createDirectory([kept]);
    const auditLog = {} as TV3AuditLog;

    const response = await link(owner(), directory.id, joining, auditLog);

    expect(response.status).toBe(200);
    expect((await workspaceIdsOf(response)).sort()).toEqual([kept, joining].sort());
    expect(await directoryOf(joining)).toBe(directory.id);
    const stored = await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directory.id } });
    expect(stored.updatedAt.getTime()).toBeGreaterThanOrEqual(new Date(directory.updatedAt).getTime());
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: directory.id,
      oldObject: { workspaceIds: [kept] },
      newObject: { workspaceIds: [kept, joining].sort(), pausedSurveyIds: [] },
    });
  });

  test("linking a workspace the directory already has changes nothing, so a retry is safe", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const before = await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directory.id } });

    const response = await link(owner(), directory.id, workspaceId);

    expect(response.status).toBe(200);
    expect(await workspaceIdsOf(response)).toEqual([workspaceId]);
    expect(
      (await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directory.id } })).updatedAt
    ).toEqual(before.updatedAt);
  });

  test("a workspace that uses another directory is a 409 naming it, and it stays where it is", async () => {
    const workspaceId = await createWorkspace();
    const current = await createDirectory([workspaceId]);
    const other = await createDirectory();

    const response = await link(owner(), other.id, workspaceId);

    expect(await outcomeOf(response)).toEqual({
      status: 409,
      code: "contact_directory_workspace_in_other_directory",
    });
    expect((await problemOf(response)).details).toEqual({ workspaceIds: [workspaceId] });
    expect(await directoryOf(workspaceId)).toBe(current.id);
  });

  test("an archived directory is a 409 and takes no workspace", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory();
    await prisma.contactDirectory.update({ where: { id: directory.id }, data: { isArchived: true } });

    expect(await outcomeOf(await link(owner(), directory.id, workspaceId))).toEqual({
      status: 409,
      code: "contact_directory_archived",
    });
    expect(await directoryOf(workspaceId)).toBeNull();
  });

  test("of two links of one workspace to two directories at once, exactly one wins", async () => {
    const workspaceId = await createWorkspace();
    const [first, second] = [await createDirectory(), await createDirectory()];

    const outcomes = await Promise.all(
      [first, second].map((directory) => link(owner(), directory.id, workspaceId).then(outcomeOf))
    );

    expect(outcomes).toEqual(
      expect.arrayContaining([
        { status: 200 },
        { status: 409, code: "contact_directory_workspace_in_other_directory" },
      ])
    );
    expect([first.id, second.id]).toContain(await directoryOf(workspaceId));
  });
});

describe("unlinking a workspace", () => {
  test("only clears its link: contacts and segments stay in the directory (ADR 0063)", async () => {
    const [kept, leaving] = [await createWorkspace(), await createWorkspace()];
    const directory = await createDirectory([kept, leaving]);
    const contact = await prisma.contact.create({
      data: { workspaceId: leaving, directoryId: directory.id },
    });
    const auditLog = {} as TV3AuditLog;

    const response = await unlink(
      apiKeyAuth(await makeKey("unlinker", WRITE, [{ workspaceId: leaving, permission: "manage" }])),
      directory.id,
      leaving,
      undefined,
      auditLog
    );

    expect(response.status).toBe(204);
    expect(await directoryOf(leaving)).toBeNull();
    expect(await directoryOf(kept)).toBe(directory.id);
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } })).toMatchObject({
      directoryId: directory.id,
    });
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: directory.id,
      oldObject: { workspaceIds: [kept, leaving].sort() },
      newObject: { workspaceIds: [kept], pausedSurveyIds: [] },
    });
    // A directory left with workspaces stays active; so does one left with none (ADR 0064).
    expect(
      (await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directory.id } })).isArchived
    ).toBe(false);
  });

  test.each([
    [undefined, 1],
    ["pause", 0],
    ["keep", 0],
  ] as const)("with targetedSurveys %s, resolves the refusal's viewer %i times", async (choice, calls) => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    vi.mocked(resolveV3TargetedSurveysViewer).mockClear();

    expect((await unlink(owner(), directory.id, workspaceId, choice)).status).toBe(204);
    expect(resolveV3TargetedSurveysViewer).toHaveBeenCalledTimes(calls);
  });

  test("unlinking a workspace the directory doesn't have changes nothing and answers 204", async () => {
    const [linkedElsewhere, unlinkedWorkspace] = [await createWorkspace(), await createWorkspace()];
    const elsewhere = await createDirectory([linkedElsewhere]);
    const directory = await createDirectory();

    expect((await unlink(owner(), directory.id, linkedElsewhere)).status).toBe(204);
    expect((await unlink(owner(), directory.id, unlinkedWorkspace)).status).toBe(204);
    expect(await directoryOf(linkedElsewhere)).toBe(elsewhere.id);
  });

  test("with targeted surveys and no choice, it is a 409 listing them, and nothing changes", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const running = await createTargetedSurvey(workspaceId, directory.id, "B running");
    const scheduled = await createTargetedSurvey(workspaceId, directory.id, "A scheduled", {
      status: "paused",
      publishOn: new Date(Date.now() + 86_400_000),
    });
    await createTargetedSurvey(workspaceId, directory.id, "C draft", { status: "draft" });

    const response = await unlink(owner(), directory.id, workspaceId);

    expect(await outcomeOf(response)).toEqual({
      status: 409,
      code: "contact_directory_workspace_has_targeted_surveys",
    });
    expect((await problemOf(response)).details).toEqual({
      workspaceId,
      targetedSurveys: [
        { id: scheduled.surveyId, name: "A scheduled", status: "paused" },
        { id: running.surveyId, name: "B running", status: "inProgress" },
      ],
      totalCount: 2,
      hiddenCount: 0,
    });
    expect(await directoryOf(workspaceId)).toBe(directory.id);
    expect((await surveyOf(running.surveyId)).status).toBe("inProgress");
  });

  test("an API key's 409 names only the surveys it could read: a restricted one is counted, never named", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const shared = await createTargetedSurvey(workspaceId, directory.id, "Shared");
    const restricted = await createTargetedSurvey(workspaceId, directory.id, "Restricted secret");
    await restrict(restricted.surveyId);
    const writer = apiKeyAuth(await makeKey("unlinker", WRITE, [{ workspaceId, permission: "manage" }]));

    const response = await unlink(writer, directory.id, workspaceId);

    expect(response.status).toBe(409);
    const body = await response.clone().text();
    expect(body).not.toContain("Restricted secret");
    expect(body).not.toContain(restricted.surveyId);
    expect((await problemOf(response)).details).toEqual({
      workspaceId,
      targetedSurveys: [{ id: shared.surveyId, name: "Shared", status: "inProgress" }],
      totalCount: 2,
      hiddenCount: 1,
    });
    // An Owner sees every survey of the organization, the restricted one included.
    expect((await problemOf(await unlink(owner(), directory.id, workspaceId))).details).toMatchObject({
      totalCount: 2,
      hiddenCount: 0,
    });
  });

  test("pause pauses the targeted surveys in the same write and audits each as a survey update", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const running = await createTargetedSurvey(workspaceId, directory.id, "Running");
    const scheduled = await createTargetedSurvey(workspaceId, directory.id, "Scheduled", {
      status: "paused",
      publishOn: new Date(Date.now() + 86_400_000),
    });
    const auditLog = { action: "updated", targetType: "contactDirectory", status: "success" } as TV3AuditLog;

    const response = await unlink(owner(), directory.id, workspaceId, "pause", auditLog);

    expect(response.status).toBe(204);
    expect(await directoryOf(workspaceId)).toBeNull();
    for (const { surveyId, segmentId } of [running, scheduled]) {
      expect(await surveyOf(surveyId)).toEqual({ status: "paused", publishOn: null, segmentId });
    }
    expect((auditLog.newObject as { pausedSurveyIds: string[] }).pausedSurveyIds.sort()).toEqual(
      [running.surveyId, scheduled.surveyId].sort()
    );
    const surveyAudits = vi
      .mocked(queueAuditEvent)
      .mock.calls.map(([event]) => event)
      .filter((event) => event.targetType === "survey");
    expect(surveyAudits.map((event) => event.targetId).sort()).toEqual(
      [running.surveyId, scheduled.surveyId].sort()
    );
    expect(surveyAudits[0]).toMatchObject({
      action: "updated",
      organizationId: layout.organizationId,
      newObject: { status: "paused", publishOn: null },
    });
  });

  test("keep changes nothing else: the surveys keep running on their segments, and relinking restores them", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const targeted = await createTargetedSurvey(workspaceId, directory.id, "Running");

    expect((await unlink(owner(), directory.id, workspaceId, "keep")).status).toBe(204);

    expect(await directoryOf(workspaceId)).toBeNull();
    expect(await surveyOf(targeted.surveyId)).toEqual({
      status: "inProgress",
      publishOn: null,
      segmentId: targeted.segmentId,
    });
    expect(await prisma.segment.findUniqueOrThrow({ where: { id: targeted.segmentId } })).toMatchObject({
      directoryId: directory.id,
    });
    expect(vi.mocked(queueAuditEvent).mock.calls.some(([event]) => event.targetType === "survey")).toBe(
      false
    );

    expect((await link(owner(), directory.id, workspaceId)).status).toBe(200);
    expect(await directoryOf(workspaceId)).toBe(directory.id);
    expect((await surveyOf(targeted.surveyId)).segmentId).toBe(targeted.segmentId);
  });
});

describe("who may link and unlink", () => {
  test.each([
    ["Contact directories write with only write on the workspace", WRITE, "write" as const],
    ["Contact directories read with manage on the workspace", READ, "manage" as const],
    ["manage on the workspace alone", NONE, "manage" as const],
  ])("an API key with %s may do neither", async (_label, contactDirectories, permission) => {
    const workspaceId = await createWorkspace();
    const linked = await createWorkspace();
    const directory = await createDirectory([linked]);
    const auth = apiKeyAuth(
      await makeKey("refused", contactDirectories, [
        { workspaceId, permission },
        { workspaceId: linked, permission },
      ])
    );

    expect(await outcomeOf(await link(auth, directory.id, workspaceId))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await outcomeOf(await unlink(auth, directory.id, linked, "keep"))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await directoryOf(workspaceId)).toBeNull();
    expect(await directoryOf(linked)).toBe(directory.id);
  });

  test("a Member session may do neither", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory();
    expect(await outcomeOf(await link(sessionOf(layout.users.member), directory.id, workspaceId))).toEqual({
      status: 403,
      code: "forbidden",
    });
  });

  test("a workspace of another organization is a 403, even for a caller who manages both", async () => {
    const directory = await createDirectory();
    const auth = sessionOf(layout.users.twoOrgOwner);

    expect(await outcomeOf(await link(auth, directory.id, layout.foreignWorkspace))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await outcomeOf(await unlink(auth, directory.id, layout.foreignWorkspace))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await directoryOf(layout.foreignWorkspace)).not.toBe(directory.id);
  });

  test("an unknown directory answers like an unknown workspace, and like a directory of another organization", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory();
    const foreignDirectoryId = (await directoryOf(layout.foreignWorkspace)) as string;

    const unknownDirectory = await link(owner(), "clunknown0000000000000000", workspaceId);
    const foreignDirectory = await link(owner(), foreignDirectoryId, workspaceId);
    const unknownWorkspace = await link(owner(), directory.id, "clunknown0000000000000000");
    for (const response of [unknownDirectory, foreignDirectory, unknownWorkspace]) {
      expect(await outcomeOf(response)).toEqual({ status: 403, code: "forbidden" });
    }
  });

  test("without Contacts on the plan, an authorized caller gets 403 after authorization", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory();
    entitlement.contacts = false;

    const refused = await link(owner(), directory.id, workspaceId);
    expect(refused.status).toBe(403);
    expect((await problemOf(refused)).detail).toContain("contacts feature");
    const member = await link(sessionOf(layout.users.member), directory.id, workspaceId);
    expect((await problemOf(member)).detail).not.toContain("contacts feature");
    expect(await directoryOf(workspaceId)).toBeNull();
  });
});

/**
 * ENG-7746: linking a workspace to a directory with workspaces also needs contents write on the directory,
 * through a workspace linked to it. Without it, Contact directories write and manage on one workspace
 * would reach every directory's contents: unlink the workspace, then link it wherever.
 */
describe("linking into a directory whose contents the caller can't write", () => {
  /** Directory D, linked to X and holding a contact; W, a workspace with no directory. */
  const directoryWithContents = async () => {
    const [x, w] = [await createWorkspace(), await createWorkspace()];
    const directory = await createDirectory([x]);
    await prisma.contact.create({ data: { workspaceId: x, directoryId: directory.id } });
    return { directoryId: directory.id, x, w };
  };

  test("unlinking the one workspace a key manages, then linking it to a directory with contacts, is a 403", async () => {
    const own = await createWorkspace();
    const ownDirectory = await createDirectory([own]);
    const { directoryId, x } = await directoryWithContents();
    const auth = apiKeyAuth(await makeKey("escalation", WRITE, [{ workspaceId: own, permission: "manage" }]));

    expect((await unlink(auth, ownDirectory.id, own)).status).toBe(204);
    const linked = await link(auth, directoryId, own);

    expect(await outcomeOf(linked)).toEqual({ status: 403, code: "forbidden" });
    expect(await directoryOf(own)).toBeNull();
    expect(await directoryOf(x)).toBe(directoryId);
  });

  test("write on a workspace already linked to the directory is enough", async () => {
    const { directoryId, x, w } = await directoryWithContents();
    const auth = apiKeyAuth(
      await makeKey("writes-linked", WRITE, [
        { workspaceId: w, permission: "manage" },
        { workspaceId: x, permission: "write" },
      ])
    );

    expect((await link(auth, directoryId, w)).status).toBe(200);
    expect(await directoryOf(w)).toBe(directoryId);
  });

  test("read on a workspace already linked to the directory is not: read access never becomes write", async () => {
    const { directoryId, x, w } = await directoryWithContents();
    const auth = apiKeyAuth(
      await makeKey("reads-linked", WRITE, [
        { workspaceId: w, permission: "manage" },
        { workspaceId: x, permission: "read" },
      ])
    );

    expect(await outcomeOf(await link(auth, directoryId, w))).toEqual({ status: 403, code: "forbidden" });
    expect(await directoryOf(w)).toBeNull();
  });

  test("a directory with no workspaces has no reachable contents, so manage on the workspace is enough", async () => {
    const w = await createWorkspace();
    const directory = await createDirectory();
    const auth = apiKeyAuth(await makeKey("empty", WRITE, [{ workspaceId: w, permission: "manage" }]));

    expect((await link(auth, directory.id, w)).status).toBe(200);
    expect(await directoryOf(w)).toBe(directory.id);
  });

  test("linking a workspace the directory already has stays a no-op 200", async () => {
    const { directoryId, w } = await directoryWithContents();
    expect((await link(owner(), directoryId, w)).status).toBe(200);
    const auth = apiKeyAuth(await makeKey("repeat", WRITE, [{ workspaceId: w, permission: "manage" }]));

    expect((await link(auth, directoryId, w)).status).toBe(200);
    expect(await directoryOf(w)).toBe(directoryId);
  });

  test.each(["owner", "manager"] as const)("a session %s may still link", async (role) => {
    const { directoryId, w } = await directoryWithContents();

    expect((await link(sessionOf(layout.users[role]), directoryId, w)).status).toBe(200);
    expect(await directoryOf(w)).toBe(directoryId);
  });

  test("a link that waited for an unlink of the caller's only writable linked workspace is refused", async () => {
    const { directoryId, x, w } = await directoryWithContents();
    // A workspace the caller can't write, still linked once X goes: left with none, the directory
    // would have no contents to protect, and would take W.
    const y = await createWorkspace();
    await prisma.workspace.update({ where: { id: y }, data: { contactDirectoryId: directoryId } });
    const auth = apiKeyAuth(
      await makeKey("racing", WRITE, [
        { workspaceId: w, permission: "manage" },
        { workspaceId: x, permission: "write" },
      ])
    );
    let linking: Promise<Response> | undefined;

    // An unlink of X holds the directory's lock, as the service's save does; the link starts meanwhile,
    // after its access checks found X linked.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ContactDirectory" WHERE "id" = ${directoryId} FOR UPDATE`;
        await tx.workspace.update({ where: { id: x }, data: { contactDirectoryId: null } });
        linking = link(auth, directoryId, w);
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect(await outcomeOf((await linking) as Response)).toEqual({ status: 403, code: "forbidden" });
    expect(await directoryOf(w)).toBeNull();
  });
});

describe("the surveys that target a directory", () => {
  test("are listed per linked workspace, a scheduled one as paused, with Contact directories read", async () => {
    const [busy, quiet] = [await createWorkspace("Busy"), await createWorkspace("Quiet")];
    const directory = await createDirectory([busy, quiet]);
    const running = await createTargetedSurvey(busy, directory.id, "Running");
    const scheduled = await createTargetedSurvey(busy, directory.id, "Scheduled", {
      status: "paused",
      publishOn: new Date(Date.now() + 86_400_000),
    });
    const reader = await makeKey("reader", READ, [
      { workspaceId: busy, permission: "read" },
      { workspaceId: quiet, permission: "read" },
    ]);

    const response = await targetedSurveysOf(apiKeyAuth(reader), directory.id);

    expect(response.status).toBe(200);
    const { data } = (await response.json()) as { data: unknown };
    expect(zContactDirectoryTargetedSurveys.parse(data)).toEqual({
      workspaces: [
        {
          workspaceId: busy,
          surveys: [
            { id: running.surveyId, name: "Running", status: "inProgress" },
            { id: scheduled.surveyId, name: "Scheduled", status: "paused" },
          ],
          totalCount: 2,
          hiddenCount: 0,
        },
        { workspaceId: quiet, surveys: [], totalCount: 0, hiddenCount: 0 },
      ],
    });
  });

  test("name only surveys the caller could read elsewhere: the rest are counted per workspace", async () => {
    const [readable, unreadable] = [await createWorkspace("Readable"), await createWorkspace("Unreadable")];
    const directory = await createDirectory([readable, unreadable]);
    const shared = await createTargetedSurvey(readable, directory.id, "Shared");
    const restricted = await createTargetedSurvey(readable, directory.id, "Restricted secret");
    await restrict(restricted.surveyId);
    const elsewhere = await createTargetedSurvey(unreadable, directory.id, "Unreadable secret");
    await createTargetedSurvey(unreadable, directory.id, "Unreadable secret 2");

    const directoryOnly = apiKeyAuth(await makeKey("directory-only", READ));
    const oneWorkspace = apiKeyAuth(
      await makeKey("one-workspace", READ, [{ workspaceId: readable, permission: "manage" }])
    );

    const onlyDirectory = await targetedSurveysOf(directoryOnly, directory.id);
    expect(onlyDirectory.status).toBe(200);
    const text = await onlyDirectory.clone().text();
    for (const secret of ["Shared", "Restricted secret", "Unreadable secret", elsewhere.surveyId]) {
      expect(text).not.toContain(secret);
    }
    const counts = (await onlyDirectory.json()) as { data: unknown };
    expect(zContactDirectoryTargetedSurveys.parse(counts.data)).toEqual({
      workspaces: expect.arrayContaining([
        { workspaceId: readable, surveys: [], totalCount: 2, hiddenCount: 2 },
        { workspaceId: unreadable, surveys: [], totalCount: 2, hiddenCount: 2 },
      ]),
    });

    const withWorkspace = (await (await targetedSurveysOf(oneWorkspace, directory.id)).json()) as {
      data: unknown;
    };
    expect(zContactDirectoryTargetedSurveys.parse(withWorkspace.data)).toEqual({
      workspaces: expect.arrayContaining([
        {
          workspaceId: readable,
          surveys: [{ id: shared.surveyId, name: "Shared", status: "inProgress" }],
          totalCount: 2,
          hiddenCount: 1,
        },
        { workspaceId: unreadable, surveys: [], totalCount: 2, hiddenCount: 2 },
      ]),
    });

    // An Owner reads every workspace and every survey of the organization: nothing is hidden.
    const asOwner = (await (await targetedSurveysOf(owner(), directory.id)).json()) as {
      data: { workspaces: { hiddenCount: number; surveys: unknown[] }[] };
    };
    expect(asOwner.data.workspaces.map(({ hiddenCount, surveys }) => [hiddenCount, surveys.length])).toEqual([
      [0, 2],
      [0, 2],
    ]);
  });

  test("need Contact directories read: workspace permissions alone are refused, like an unknown directory", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const workspaceOnly = apiKeyAuth(
      await makeKey("workspace-only", NONE, [{ workspaceId, permission: "manage" }])
    );

    expect(await outcomeOf(await targetedSurveysOf(workspaceOnly, directory.id))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await outcomeOf(await targetedSurveysOf(owner(), "clunknown0000000000000000"))).toEqual({
      status: 403,
      code: "forbidden",
    });
    entitlement.contacts = false;
    expect((await targetedSurveysOf(owner(), directory.id)).status).toBe(403);
  });

  test("a directory read after an unlink with keep no longer lists the workspace", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    await createTargetedSurvey(workspaceId, directory.id, "Running");
    await unlink(owner(), directory.id, workspaceId, "keep");

    const response = await getV3ContactDirectory({ contactDirectoryId: directory.id, ...context(owner()) });
    expect(await workspaceIdsOf(response)).toEqual([]);
    const targeted = (await (await targetedSurveysOf(owner(), directory.id)).json()) as {
      data: { workspaces: unknown[] };
    };
    expect(targeted.data.workspaces).toEqual([]);
  });
});

import { createId } from "@paralleldrive/cuid2";
import { expect } from "vitest";
import { prisma } from "@formbricks/database";
import { createV3ContactDirectory } from "@/app/api/v3/contact-directories/lib/operations";
import { ZV3CreateContactDirectoryBody } from "@/app/api/v3/contact-directories/lib/schemas";
import {
  linkV3ContactDirectoryWorkspace,
  listV3ContactDirectoryTargetedSurveys,
  unlinkV3ContactDirectoryWorkspace,
} from "@/app/api/v3/contact-directories/lib/workspace-link-operations";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { sessionOf } from "@/integration/dashboards-fixture";
import { resetDb } from "@/integration/reset-db";

/**
 * Shared seed and helpers for the `workspace-links.*.integration.test.ts` files: linking and unlinking a
 * workspace through v3 (ENG-7746, ADR 0063, ADR 0070). Each test file imports its own copy of this module,
 * so `layout` and the name counter are per file. Every file must `vi.mock` the license check (Contacts
 * entitlement) and the audit-log handler itself, and run `beforeAll(seed, 120_000)`.
 */

export type TAccess = { read: boolean; write: boolean };
export type TPermission = "read" | "write" | "manage";
export type TKey = {
  id: string;
  organizationId: string;
  organizationAccess: { accessControl: TAccess; contactDirectories: TAccess };
  workspaces: { workspaceId: string; permission: TPermission }[];
};

export const NONE: TAccess = { read: false, write: false };
export const WRITE: TAccess = { read: false, write: true };
export const READ: TAccess = { read: true, write: false };

export const layout = {
  organizationId: "",
  foreignOrganizationId: "",
  foreignWorkspace: "",
  users: { owner: "", manager: "", member: "", twoOrgOwner: "" },
};

export const apiKeyAuth = (key: TKey): TV3Authentication =>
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

export const context = (authentication: TV3Authentication, auditLog?: TV3AuditLog) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
  ...(auditLog ? { auditLog } : {}),
});

export const owner = () => sessionOf(layout.users.owner);

let counter = 0;
export const unique = (prefix: string) => `${prefix} ${++counter}`;

/** A workspace with no directory, projected into SpiceDB so the organization's Owners manage it. */
export const createWorkspace = async (name = unique("Workspace"), organizationId = layout.organizationId) => {
  const { id } = await prisma.workspace.create({ data: { name, organizationId }, select: { id: true } });
  await synchronizeAuthzedIntegrationFixture();
  return id;
};

/** A directory with the given workspaces, made through the service as the app makes one. */
export const createDirectory = async (workspaceIds: string[] = []) => {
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

export const makeKey = async (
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

export const link = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  workspaceId: string,
  auditLog?: TV3AuditLog
) => linkV3ContactDirectoryWorkspace({ contactDirectoryId, workspaceId, ...context(auth, auditLog) });

export const unlink = (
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

export const targetedSurveysOf = (auth: TV3Authentication, contactDirectoryId: string) =>
  listV3ContactDirectoryTargetedSurveys({ contactDirectoryId, ...context(auth) });

export const directoryOf = async (workspaceId: string) =>
  (await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).contactDirectoryId;

export const workspaceIdsOf = async (response: Response) =>
  ((await response.clone().json()) as { data: { workspaces: { id: string }[] } }).data.workspaces.map(
    ({ id }) => id
  );

export const problemOf = async (response: Response) =>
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
export const createTargetedSurvey = async (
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
export const restrict = (id: string) =>
  prisma.survey.update({ where: { id }, data: { visibility: "restricted" }, select: { id: true } });

export const surveyOf = (id: string) =>
  prisma.survey.findUniqueOrThrow({
    where: { id },
    select: { status: true, publishOn: true, segmentId: true },
  });

export const seed = async () => {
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

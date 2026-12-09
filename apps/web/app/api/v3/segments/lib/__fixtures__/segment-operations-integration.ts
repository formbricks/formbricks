import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@formbricks/database";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import {
  createV3Segment,
  deleteV3Segment,
  getV3Segment,
  patchV3Segment,
} from "@/app/api/v3/segments/lib/segment-operations";
import { ZV3CreateSegmentBody, ZV3PatchSegmentBody } from "@/app/api/v3/segments/lib/write-schemas";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";

/**
 * Seeding and request helpers shared by the `segment-operations.*.integration.test.ts` files: the v3
 * single-segment operations (ENG-7746, ADR 0070) against real PostgreSQL and SpiceDB, called the way the
 * routes and the MCP tools call them. Each test file runs `seed` in its own `beforeAll` and declares its own
 * `vi.mock` of the contacts entitlement.
 *
 * Layout: workspaces A and B share directory D; C has directory F of its own; the foreign organization has
 * its own workspace and directory. A has an open survey and a restricted one an API key can't see; B and C
 * have an open survey each.
 */

type TKeyName = "writeA" | "writeB" | "readA" | "writeC" | "foreign";
type TKey = { id: string; organizationId: string; workspaceIds: string[]; permission: "read" | "write" };

const NONE = { read: false, write: false };

export const layout = {
  organizationId: "",
  workspaceA: "",
  workspaceB: "",
  workspaceC: "",
  directoryD: "",
  directoryF: "",
  foreignDirectory: "",
  owner: "",
  surveyA: "",
  surveyARestricted: "",
  surveyB: "",
  surveyC: "",
  keys: {} as Record<TKeyName, TKey>,
};

const apiKeyAuth = (key: TKey): TV3Authentication =>
  ({
    type: "apiKey",
    apiKeyId: key.id,
    organizationId: key.organizationId,
    organizationAccess: { accessControl: NONE, contactDirectories: NONE },
    workspacePermissions: key.workspaceIds.map((workspaceId) => ({
      workspaceId,
      workspaceName: "W",
      permission: key.permission,
    })),
  }) as never;

export const keyAuth = (name: TKeyName) => apiKeyAuth(layout.keys[name]);

export const context = (authentication: TV3Authentication, auditLog?: TV3AuditLog) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
  ...(auditLog ? { auditLog } : {}),
});

let counter = 0;
export const uniqueTitle = () => `Segment ${++counter}`;

export const attributeFilter = (key: string, value: string) => ({
  id: createId(),
  connector: null,
  resource: {
    id: createId(),
    root: { type: "attribute", contactAttributeKey: key },
    qualifier: { operator: "equals" },
    value,
  },
});

export const interactionFilter = (surveyIds: string[], amount = 30) => ({
  id: createId(),
  connector: null,
  resource: {
    id: createId(),
    root: { type: "surveyInteraction" },
    qualifier: { operator: "haveSeen" },
    value: { surveyScope: "specific", surveyIds, within: { amount, unit: "days" } },
  },
});

export const nestedFilter = (segmentId: string) => ({
  id: createId(),
  connector: null,
  resource: {
    id: createId(),
    root: { type: "segment", segmentId },
    qualifier: { operator: "userIsIn" },
    value: segmentId,
  },
});

export const create = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  body: { title: string; description?: string | null; filters: unknown[] },
  auditLog?: TV3AuditLog
) =>
  createV3Segment({
    contactDirectoryId,
    body: ZV3CreateSegmentBody.parse(body),
    ...context(auth, auditLog),
  });

export const patch = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  segmentId: string,
  body: Record<string, unknown>,
  auditLog?: TV3AuditLog
) =>
  patchV3Segment({
    contactDirectoryId,
    segmentId,
    body: ZV3PatchSegmentBody.parse(body),
    ...context(auth, auditLog),
  });

export const get = (auth: TV3Authentication, contactDirectoryId: string, segmentId: string) =>
  getV3Segment({ contactDirectoryId, segmentId, ...context(auth) });

export const remove = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  segmentId: string,
  auditLog?: TV3AuditLog
) => deleteV3Segment({ contactDirectoryId, segmentId, ...context(auth, auditLog) });

type TSegmentBody = {
  data: {
    id: string;
    title: string;
    description: string | null;
    updatedAt: string;
    filters: { resource: { value: { surveyIds?: string[]; within?: { amount: number } } } }[];
  };
};

type TProblem = {
  code: string;
  invalid_params?: { name: string; code?: string; identifier?: string }[];
  details?: Record<string, unknown>;
};

export const dataOf = async (response: Response) => ((await response.clone().json()) as TSegmentBody).data;
export const problemOf = async (response: Response) => (await response.clone().json()) as TProblem;

/** A shared segment of a directory, inserted directly so a test can name surveys the service would refuse. */
export const insertSegment = async (
  directoryId: string,
  workspaceId: string,
  filters: unknown[],
  extra: { isPrivate?: boolean; title?: string } = {}
) =>
  (
    await prisma.segment.create({
      data: {
        title: extra.title ?? uniqueTitle(),
        isPrivate: extra.isPrivate ?? false,
        workspaceId,
        directoryId,
        filters: filters as TBaseFilters,
      },
      select: { id: true },
    })
  ).id;

export const createSurvey = async (workspaceId: string, extra: Record<string, unknown> = {}) =>
  (
    await prisma.survey.create({
      data: { name: "Survey", type: "app", status: "inProgress", workspaceId, ...extra },
      select: { id: true },
    })
  ).id;

export const seed = async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Segment writes Org" } });
  const foreign = await prisma.organization.create({ data: { name: "Foreign Org" } });
  layout.organizationId = organization.id;

  const a = await createWorkspaceWithContactDirectory(organization.id, "A");
  layout.workspaceA = a.workspaceId;
  layout.directoryD = a.directoryId;
  layout.workspaceB = await createWorkspaceOnContactDirectory(organization.id, a.directoryId, "B");
  const c = await createWorkspaceWithContactDirectory(organization.id, "C");
  layout.workspaceC = c.workspaceId;
  layout.directoryF = c.directoryId;
  const foreignWorkspace = await createWorkspaceWithContactDirectory(foreign.id, "Foreign");
  layout.foreignDirectory = foreignWorkspace.directoryId;

  for (const [directoryId, workspaceId] of [
    [a.directoryId, a.workspaceId],
    [c.directoryId, c.workspaceId],
  ]) {
    await prisma.contactAttributeKey.create({
      data: { key: "plan", name: "plan", dataType: "string", directoryId, workspaceId },
    });
  }

  const owner = await prisma.user.create({ data: { email: "owner@segment-writes.test", name: "Owner" } });
  await prisma.membership.create({
    data: { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
  });
  layout.owner = owner.id;

  layout.surveyA = await createSurvey(a.workspaceId);
  layout.surveyARestricted = await createSurvey(a.workspaceId, {
    visibility: "restricted",
    ownerId: owner.id,
  });
  layout.surveyB = await createSurvey(layout.workspaceB);
  layout.surveyC = await createSurvey(c.workspaceId);

  const makeKey = async (
    label: string,
    permission: "read" | "write",
    workspaceIds: string[],
    organizationId = organization.id
  ): Promise<TKey> => {
    const key = await prisma.apiKey.create({
      data: {
        hashedKey: `${label}-hash`,
        label,
        organizationId,
        organizationAccess: { accessControl: NONE, contactDirectories: NONE },
      },
    });
    for (const workspaceId of workspaceIds) {
      await prisma.apiKeyWorkspace.create({ data: { apiKeyId: key.id, permission, workspaceId } });
    }
    return { id: key.id, organizationId, workspaceIds, permission };
  };
  layout.keys = {
    writeA: await makeKey("write-a", "write", [a.workspaceId]),
    writeB: await makeKey("write-b", "write", [layout.workspaceB]),
    readA: await makeKey("read-a", "read", [a.workspaceId]),
    writeC: await makeKey("write-c", "write", [c.workspaceId]),
    foreign: await makeKey("foreign", "write", [foreignWorkspace.workspaceId], foreign.id),
  };

  await synchronizeAuthzedIntegrationFixture();
};

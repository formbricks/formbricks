import { createId } from "@paralleldrive/cuid2";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { listV3Segments } from "./operations";
import { createV3Segment, deleteV3Segment, getV3Segment, patchV3Segment } from "./segment-operations";
import { ZV3CreateSegmentBody, ZV3PatchSegmentBody } from "./write-schemas";

/**
 * The v3 single-segment operations (ENG-7746, ADR 0065) against real PostgreSQL and SpiceDB, called the
 * way the routes and the MCP tools call them.
 *
 * Layout: workspaces A and B share directory D; C has directory F of its own; the foreign organization has
 * its own workspace and directory. A has an open survey and a restricted one an API key can't see; B and C
 * have an open survey each.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => entitlement.contacts),
}));

type TKeyName = "writeA" | "writeB" | "readA" | "writeC" | "foreign";
type TKey = { id: string; organizationId: string; workspaceIds: string[]; permission: "read" | "write" };

const NONE = { read: false, write: false };

const layout = {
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

const keyAuth = (name: TKeyName) => apiKeyAuth(layout.keys[name]);

const context = (authentication: TV3Authentication, auditLog?: TV3AuditLog) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
  ...(auditLog ? { auditLog } : {}),
});

let counter = 0;
const uniqueTitle = () => `Segment ${++counter}`;

const attributeFilter = (key: string, value: string) => ({
  id: createId(),
  connector: null,
  resource: {
    id: createId(),
    root: { type: "attribute", contactAttributeKey: key },
    qualifier: { operator: "equals" },
    value,
  },
});

const interactionFilter = (surveyIds: string[], amount = 30) => ({
  id: createId(),
  connector: null,
  resource: {
    id: createId(),
    root: { type: "surveyInteraction" },
    qualifier: { operator: "haveSeen" },
    value: { surveyScope: "specific", surveyIds, within: { amount, unit: "days" } },
  },
});

const nestedFilter = (segmentId: string) => ({
  id: createId(),
  connector: null,
  resource: {
    id: createId(),
    root: { type: "segment", segmentId },
    qualifier: { operator: "userIsIn" },
    value: segmentId,
  },
});

const create = (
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

const patch = (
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

const get = (auth: TV3Authentication, contactDirectoryId: string, segmentId: string) =>
  getV3Segment({ contactDirectoryId, segmentId, ...context(auth) });

const remove = (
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

const dataOf = async (response: Response) => ((await response.clone().json()) as TSegmentBody).data;
const problemOf = async (response: Response) => (await response.clone().json()) as TProblem;

/** A shared segment of a directory, inserted directly so a test can name surveys the service would refuse. */
const insertSegment = async (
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

const createSurvey = async (workspaceId: string, extra: Record<string, unknown> = {}) =>
  (
    await prisma.survey.create({
      data: { name: "Survey", type: "app", status: "inProgress", workspaceId, ...extra },
      select: { id: true },
    })
  ).id;

const seed = async () => {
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

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("who reads and writes a directory's segments", () => {
  test.each([
    ["an API key with write on A", "writeA"],
    ["an API key with write on B only, the directory's other workspace", "writeB"],
  ] as const)("%s creates, reads, updates and deletes a shared segment", async (_label, key) => {
    const auth = keyAuth(key);
    const created = await create(auth, layout.directoryD, {
      title: uniqueTitle(),
      filters: [attributeFilter("plan", "pro")],
    });
    expect(created.status).toBe(201);
    const { id } = await dataOf(created);

    expect((await get(auth, layout.directoryD, id)).status).toBe(200);
    expect((await patch(auth, layout.directoryD, id, { description: "Pro users" })).status).toBe(200);
    expect((await remove(auth, layout.directoryD, id)).status).toBe(204);
    expect(await prisma.segment.findUnique({ where: { id } })).toBeNull();
  });

  test("a writer in B edits a segment made in A (decision 24)", async () => {
    const { id } = await dataOf(
      await create(keyAuth("writeA"), layout.directoryD, {
        title: uniqueTitle(),
        filters: [attributeFilter("plan", "pro")],
      })
    );

    const response = await patch(keyAuth("writeB"), layout.directoryD, id, { title: uniqueTitle() });

    expect(response.status).toBe(200);
  });

  test("an Owner session creates", async () => {
    const response = await create(sessionOf(layout.owner), layout.directoryD, {
      title: uniqueTitle(),
      filters: [attributeFilter("plan", "pro")],
    });
    expect(response.status).toBe(201);
  });

  test("a read-only API key reads a segment but every write answers 403", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    const reader = keyAuth("readA");

    expect((await get(reader, layout.directoryD, id)).status).toBe(200);
    const outcomes = await Promise.all([
      create(reader, layout.directoryD, {
        title: uniqueTitle(),
        filters: [attributeFilter("plan", "x")],
      }).then(outcomeOf),
      patch(reader, layout.directoryD, id, { title: uniqueTitle() }).then(outcomeOf),
      remove(reader, layout.directoryD, id).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 3 }, () => ({ status: 403, code: "forbidden" })));
  });

  test.each([
    ["an API key on another directory's workspace", "writeC"],
    ["an API key of another organization", "foreign"],
  ] as const)("%s gets 403 on every operation", async (_label, key) => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    const auth = keyAuth(key);

    const outcomes = await Promise.all([
      create(auth, layout.directoryD, { title: uniqueTitle(), filters: [attributeFilter("plan", "x")] }).then(
        outcomeOf
      ),
      get(auth, layout.directoryD, id).then(outcomeOf),
      patch(auth, layout.directoryD, id, { title: uniqueTitle() }).then(outcomeOf),
      remove(auth, layout.directoryD, id).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 4 }, () => ({ status: 403, code: "forbidden" })));
    expect(await prisma.segment.findUnique({ where: { id } })).not.toBeNull();
  });

  test("a segment of another directory answers 403 through a directory the caller reaches", async () => {
    const id = await insertSegment(layout.directoryF, layout.workspaceC, [attributeFilter("plan", "pro")]);
    const auth = keyAuth("writeA");

    expect((await get(auth, layout.directoryD, id)).status).toBe(403);
    expect((await patch(auth, layout.directoryD, id, { title: uniqueTitle() })).status).toBe(403);
    expect((await remove(auth, layout.directoryD, id)).status).toBe(403);
    expect(await prisma.segment.findUnique({ where: { id } })).not.toBeNull();
  });

  test("a survey's own private segment answers 403 on every single-segment operation", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")], {
      isPrivate: true,
      title: layout.surveyA,
    });
    const auth = keyAuth("writeA");

    expect((await get(auth, layout.directoryD, id)).status).toBe(403);
    expect((await patch(auth, layout.directoryD, id, { description: "x" })).status).toBe(403);
    expect((await remove(auth, layout.directoryD, id)).status).toBe(403);
    expect(await prisma.segment.findUnique({ where: { id } })).not.toBeNull();
  });

  test("an unknown segment answers 403", async () => {
    expect((await get(keyAuth("writeA"), layout.directoryD, createId())).status).toBe(403);
  });

  test("without the advanced-targeting licence, reads and writes answer 403 and nothing is written", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    entitlement.contacts = false;
    const title = uniqueTitle();
    const auth = keyAuth("writeA");

    const outcomes = await Promise.all([
      create(auth, layout.directoryD, { title, filters: [attributeFilter("plan", "pro")] }).then(outcomeOf),
      get(auth, layout.directoryD, id).then(outcomeOf),
      patch(auth, layout.directoryD, id, { title: uniqueTitle() }).then(outcomeOf),
      remove(auth, layout.directoryD, id).then(outcomeOf),
    ]);
    expect(outcomes.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
    expect(await prisma.segment.count({ where: { title } })).toBe(0);
    expect(await prisma.segment.findUnique({ where: { id } })).not.toBeNull();
  });
});

describe("creating a segment", () => {
  test("stores a shared segment of the directory and answers it with a Location, audited", async () => {
    const auditLog = {} as TV3AuditLog;
    const title = uniqueTitle();
    const response = await create(
      keyAuth("writeB"),
      layout.directoryD,
      { title, description: "Pro plan", filters: [attributeFilter("plan", "pro")] },
      auditLog
    );

    expect(response.status).toBe(201);
    const segment = await dataOf(response);
    expect(response.headers.get("Location")).toBe(
      `/api/v3/contact-directories/${layout.directoryD}/segments/${segment.id}`
    );
    expect(segment).toMatchObject({ title, description: "Pro plan" });
    expect(await prisma.segment.findUniqueOrThrow({ where: { id: segment.id } })).toMatchObject({
      directoryId: layout.directoryD,
      workspaceId: layout.workspaceB,
      isPrivate: false,
    });
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: segment.id,
      newObject: expect.objectContaining({ id: segment.id, title }),
    });
  });

  test("a title another segment of the directory holds is a 409 segment_title_taken, even from the other workspace", async () => {
    const title = uniqueTitle();
    await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")], { title });

    const response = await create(keyAuth("writeB"), layout.directoryD, {
      title,
      filters: [attributeFilter("plan", "pro")],
    });

    expect(await outcomeOf(response)).toEqual({ status: 409, code: "segment_title_taken" });
    expect(await prisma.segment.count({ where: { title } })).toBe(1);
  });

  test("the same title in another directory is fine", async () => {
    const title = uniqueTitle();
    await insertSegment(layout.directoryF, layout.workspaceC, [attributeFilter("plan", "pro")], { title });

    expect(
      (
        await create(keyAuth("writeA"), layout.directoryD, {
          title,
          filters: [attributeFilter("plan", "pro")],
        })
      ).status
    ).toBe(201);
  });

  test("attribute keys and nested segments the directory doesn't have are 422 invalid_reference, each named", async () => {
    const otherDirectorySegment = await insertSegment(layout.directoryF, layout.workspaceC, [
      attributeFilter("plan", "pro"),
    ]);
    const privateSegment = await insertSegment(
      layout.directoryD,
      layout.workspaceB,
      [attributeFilter("plan", "pro")],
      { isPrivate: true, title: layout.surveyB }
    );
    const title = uniqueTitle();

    const response = await create(keyAuth("writeA"), layout.directoryD, {
      title,
      filters: [
        attributeFilter("missingKey", "x"),
        { ...nestedFilter(otherDirectorySegment), connector: "and" },
        { ...nestedFilter(privateSegment), connector: "and" },
      ],
    });

    expect(response.status).toBe(422);
    const problem = await problemOf(response);
    expect(problem.invalid_params).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "invalid_reference", identifier: "missingKey" }),
        expect.objectContaining({ code: "invalid_reference", identifier: otherDirectorySegment }),
        expect.objectContaining({ code: "invalid_reference", identifier: privateSegment }),
      ])
    );
    expect(problem.invalid_params?.every(({ name }) => name.startsWith("filters"))).toBe(true);
    expect(await prisma.segment.count({ where: { title } })).toBe(0);
  });

  test("an attribute key only another directory has is a 422 invalid_reference", async () => {
    // `plan` exists in both directories; this key exists only in F, so only the directory scope refuses it.
    const key = "onlyInDirectoryF";
    await prisma.contactAttributeKey.create({
      data: {
        key,
        name: key,
        dataType: "string",
        directoryId: layout.directoryF,
        workspaceId: layout.workspaceC,
      },
    });
    const title = uniqueTitle();

    const response = await create(keyAuth("writeA"), layout.directoryD, {
      title,
      filters: [attributeFilter(key, "x")],
    });

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({
        name: "filters.0.resource.root.contactAttributeKey",
        code: "invalid_reference",
        identifier: key,
      }),
    ]);
    expect(await prisma.segment.count({ where: { title } })).toBe(0);
  });

  test("a shared segment of the directory may be nested", async () => {
    const shared = await insertSegment(layout.directoryD, layout.workspaceB, [
      attributeFilter("plan", "pro"),
    ]);

    expect(
      (
        await create(keyAuth("writeA"), layout.directoryD, {
          title: uniqueTitle(),
          filters: [nestedFilter(shared)],
        })
      ).status
    ).toBe(201);
  });

  test("survey ids must be surveys of a writable linked workspace the caller sees", async () => {
    const auth = keyAuth("writeA");
    const outcomes = await Promise.all(
      [layout.surveyARestricted, layout.surveyB, layout.surveyC].map((surveyId) =>
        create(auth, layout.directoryD, {
          title: uniqueTitle(),
          filters: [interactionFilter([surveyId])],
        }).then((response) => response.status)
      )
    );

    expect(outcomes).toEqual([422, 422, 422]);
    expect(
      (
        await create(auth, layout.directoryD, {
          title: uniqueTitle(),
          filters: [interactionFilter([layout.surveyA])],
        })
      ).status
    ).toBe(201);
  });
});

describe("updating a segment", () => {
  test("changes only what the patch names, audited from the old segment to the new", async () => {
    const title = uniqueTitle();
    const { id } = await dataOf(
      await create(keyAuth("writeA"), layout.directoryD, {
        title,
        description: "Before",
        filters: [attributeFilter("plan", "pro")],
      })
    );
    const auditLog = {} as TV3AuditLog;

    const response = await patch(
      keyAuth("writeA"),
      layout.directoryD,
      id,
      { description: "After" },
      auditLog
    );

    expect(response.status).toBe(200);
    expect(await dataOf(response)).toMatchObject({ title, description: "After" });
    expect(auditLog).toMatchObject({
      targetId: id,
      oldObject: expect.objectContaining({ description: "Before" }),
      newObject: expect.objectContaining({ description: "After" }),
    });
  });

  test("is audited from the segment as the update found it under its lock", async () => {
    const { id } = await dataOf(
      await create(keyAuth("writeA"), layout.directoryD, {
        title: uniqueTitle(),
        filters: [attributeFilter("plan", "pro")],
      })
    );
    const renamed = uniqueTitle();
    const auditLog = {} as TV3AuditLog;
    let update: Promise<Response> | undefined;

    // A write holding the segment renames it; the update, started meanwhile, must audit what it changed.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Segment" WHERE "id" = ${id} FOR UPDATE`;
        await tx.segment.update({ where: { id }, data: { title: renamed } });
        update = patch(keyAuth("writeA"), layout.directoryD, id, { description: "After" }, auditLog);
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect((await update)?.status).toBe(200);
    expect(auditLog.oldObject).toMatchObject({ title: renamed, description: null });
    expect(auditLog.newObject).toMatchObject({ title: renamed, description: "After" });
  });

  test("a stale expectedUpdatedAt is a 409 naming the current updatedAt, and nothing changes", async () => {
    const { id, updatedAt } = await dataOf(
      await create(keyAuth("writeA"), layout.directoryD, {
        title: uniqueTitle(),
        filters: [attributeFilter("plan", "pro")],
      })
    );
    await prisma.segment.update({ where: { id }, data: { description: "Someone else" } });

    const response = await patch(keyAuth("writeA"), layout.directoryD, id, {
      description: "Mine",
      expectedUpdatedAt: updatedAt,
    });

    expect(response.status).toBe(409);
    expect((await problemOf(response)).details).toMatchObject({ expectedUpdatedAt: updatedAt });
    expect((await prisma.segment.findUniqueOrThrow({ where: { id } })).description).toBe("Someone else");
  });

  test("a current expectedUpdatedAt lets the write through", async () => {
    const { id, updatedAt } = await dataOf(
      await create(keyAuth("writeA"), layout.directoryD, {
        title: uniqueTitle(),
        filters: [attributeFilter("plan", "pro")],
      })
    );

    expect(
      (
        await patch(keyAuth("writeA"), layout.directoryD, id, {
          description: "x",
          expectedUpdatedAt: updatedAt,
        })
      ).status
    ).toBe(200);
  });

  test("renaming to a title another segment holds is a 409 segment_title_taken", async () => {
    const taken = uniqueTitle();
    await insertSegment(layout.directoryD, layout.workspaceB, [attributeFilter("plan", "pro")], {
      title: taken,
    });
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);

    expect(await outcomeOf(await patch(keyAuth("writeA"), layout.directoryD, id, { title: taken }))).toEqual({
      status: 409,
      code: "segment_title_taken",
    });
  });

  test("an added attribute key the directory doesn't have is a 422; one already stored stays saveable", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [
      attributeFilter("deletedKey", "x"),
    ]);
    const auth = keyAuth("writeA");

    expect(
      (
        await patch(auth, layout.directoryD, id, {
          filters: [
            attributeFilter("deletedKey", "x"),
            { ...attributeFilter("missingKey", "y"), connector: "and" },
          ],
        })
      ).status
    ).toBe(422);
    expect(
      (
        await patch(auth, layout.directoryD, id, {
          filters: [attributeFilter("deletedKey", "y")],
        })
      ).status
    ).toBe(200);
  });

  test("ENG-7269: a segment a survey the caller can't write is on answers 403, and nothing changes", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    const restrictedOnSegment = await createSurvey(layout.workspaceA, {
      visibility: "restricted",
      ownerId: layout.owner,
      segmentId: id,
    });

    const response = await patch(keyAuth("writeA"), layout.directoryD, id, {
      filters: [attributeFilter("plan", "enterprise")],
    });

    expect(response.status).toBe(403);
    const stored = await prisma.segment.findUniqueOrThrow({ where: { id } });
    expect(JSON.stringify(stored.filters)).toContain('"pro"');
    await prisma.survey.delete({ where: { id: restrictedOnSegment } });
  });

  test("a survey of another workspace on the segment doesn't stop a writer of B (decision 24)", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    const survey = await createSurvey(layout.workspaceA, { segmentId: id });

    expect(
      (await patch(keyAuth("writeB"), layout.directoryD, id, { filters: [attributeFilter("plan", "team")] }))
        .status
    ).toBe(200);
    await prisma.survey.delete({ where: { id: survey } });
  });
});

describe("survey ids the caller can't see", () => {
  test("are redacted on read and kept on write", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [
      interactionFilter([layout.surveyA, layout.surveyARestricted, layout.surveyB, layout.surveyC]),
    ]);
    const auth = keyAuth("writeA");

    const read = await dataOf(await get(auth, layout.directoryD, id));
    // The restricted survey (hidden from an API key) and C's (another directory) are redacted; B's is
    // another workspace of the directory, which a shared segment may name (decision 24), so it stays.
    expect([...(read.filters[0].resource.value.surveyIds ?? [])].sort()).toEqual(
      [layout.surveyA, layout.surveyB].sort()
    );

    // Sent back as read, with a rule added beside it.
    const response = await patch(auth, layout.directoryD, id, {
      filters: [...read.filters, { ...attributeFilter("plan", "pro"), connector: "and" }],
    });

    expect(response.status).toBe(200);
    const written = await dataOf(response);
    expect(written.filters).toHaveLength(2);
    expect([...(written.filters[0].resource.value.surveyIds ?? [])].sort()).toEqual(
      [layout.surveyA, layout.surveyB].sort()
    );
    const stored = (await prisma.segment.findUniqueOrThrow({ where: { id } })).filters as unknown as {
      resource: { value: { surveyIds: string[] } };
    }[];
    expect(stored).toHaveLength(2);
    expect([...stored[0].resource.value.surveyIds].sort()).toEqual(
      [layout.surveyA, layout.surveyARestricted, layout.surveyB, layout.surveyC].sort()
    );
  });

  test("ENG-6955: editing the filter that holds them is refused, as the app refuses it", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [
      interactionFilter([layout.surveyA, layout.surveyARestricted]),
    ]);
    const auth = keyAuth("writeA");
    const [filter] = (await dataOf(await get(auth, layout.directoryD, id))).filters;

    const response = await patch(auth, layout.directoryD, id, {
      filters: [
        {
          ...filter,
          resource: {
            ...filter.resource,
            value: { ...filter.resource.value, within: { amount: 60, unit: "days" } },
          },
        },
      ],
    });

    expect(response.status).toBe(422);
  });
});

describe("deleting a segment", () => {
  test("deletes an unused segment, audited with the segment as it was", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    const auditLog = {} as TV3AuditLog;

    expect((await remove(keyAuth("writeB"), layout.directoryD, id, auditLog)).status).toBe(204);
    expect(await prisma.segment.findUnique({ where: { id } })).toBeNull();
    expect(auditLog).toMatchObject({ targetId: id, oldObject: expect.objectContaining({ id }) });
  });

  test("a segment a survey uses is a 409 segment_in_use and stays", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    const survey = await createSurvey(layout.workspaceA, { segmentId: id });

    expect(await outcomeOf(await remove(keyAuth("writeA"), layout.directoryD, id))).toEqual({
      status: 409,
      code: "segment_in_use",
    });
    expect(await prisma.segment.findUnique({ where: { id } })).not.toBeNull();
    await prisma.survey.delete({ where: { id: survey } });
  });

  test("a segment another segment nests is a 409 segment_in_use and stays", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    await insertSegment(layout.directoryD, layout.workspaceB, [nestedFilter(id)]);

    expect(await outcomeOf(await remove(keyAuth("writeA"), layout.directoryD, id))).toEqual({
      status: 409,
      code: "segment_in_use",
    });
    expect(await prisma.segment.findUnique({ where: { id } })).not.toBeNull();
  });
});

describe("the segment list", () => {
  test("lists saved segments only, never a survey's own segment", async () => {
    const shared = await insertSegment(layout.directoryD, layout.workspaceA, [
      attributeFilter("plan", "pro"),
    ]);
    const own = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")], {
      isPrivate: true,
      title: createId(),
    });

    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const response = await listV3Segments({
        contactDirectoryId: layout.directoryD,
        searchParams: new URLSearchParams({ limit: "250", ...(cursor ? { cursor } : {}) }),
        ...context(keyAuth("writeA")),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { data: { id: string }[]; meta: { nextCursor: string | null } };
      ids.push(...body.data.map(({ id }) => id));
      cursor = body.meta.nextCursor ?? undefined;
    } while (cursor);

    expect(ids).toContain(shared);
    expect(ids).not.toContain(own);
  });
});

import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  create,
  dataOf,
  insertKey,
  keyAuth,
  layout,
  patch,
  problemOf,
  seed,
  uniqueKey,
} from "@/app/api/v3/contact-attribute-keys/lib/__fixtures__/key-operations-integration";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";

/** Creating and updating an attribute key through the v3 operations (ENG-7746). */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("creating an attribute key", () => {
  test("a key the directory has answers 409, whichever workspace made it", async () => {
    const existing = await insertKey();
    const response = await create(keyAuth("writeB"), layout.directoryD, { key: existing.key });
    expect(await outcomeOf(response)).toEqual({ status: 409, code: "contact_attribute_key_taken" });
  });

  test("the same key in another directory is fine", async () => {
    const existing = await insertKey();
    expect((await create(keyAuth("writeC"), layout.directoryF, { key: existing.key })).status).toBe(201);
  });

  test("a key reserved for a future default attribute answers 422 on key", async () => {
    const response = await create(keyAuth("writeA"), layout.directoryD, { key: "first_name" });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.map(({ name }) => name)).toEqual(["key"]);
  });

  test("one key past the directory's cap answers 422 limit_exceeded", async () => {
    const organization = await prisma.organization.create({ data: { name: "Cap Org" } });
    const full = await createWorkspaceWithContactDirectory(organization.id, "Full");
    await prisma.contactAttributeKey.createMany({
      data: Array.from({ length: MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT }, (_, index) => ({
        key: `cap_${index}`,
        directoryId: full.directoryId,
        workspaceId: full.workspaceId,
      })),
    });
    const owner = await prisma.user.create({ data: { email: "cap-owner@key-writes.test", name: "Cap" } });
    await prisma.membership.create({
      data: { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
    });
    await synchronizeAuthzedIntegrationFixture();

    const response = await create(sessionOf(owner.id), full.directoryId, { key: uniqueKey() });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "key", code: "limit_exceeded" }),
    ]);
    expect(await prisma.contactAttributeKey.count({ where: { directoryId: full.directoryId } })).toBe(
      MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT
    );
  });

  test("audits the key as stored", async () => {
    const auditLog = {} as TV3AuditLog;
    const response = await create(
      keyAuth("writeA"),
      layout.directoryD,
      { key: uniqueKey(), description: "Billing plan", dataType: "number" },
      auditLog
    );
    const data = await dataOf(response);
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: data.id,
      newObject: expect.objectContaining({ id: data.id, dataType: "number", description: "Billing plan" }),
    });
  });
});

describe("updating an attribute key", () => {
  test("changes the name and clears the description with null", async () => {
    const key = await insertKey();
    await prisma.contactAttributeKey.update({ where: { id: key.id }, data: { description: "Old" } });
    const auditLog = {} as TV3AuditLog;

    const response = await patch(
      keyAuth("writeA"),
      layout.directoryD,
      key.id,
      { name: "Renamed", description: null },
      auditLog
    );
    expect(response.status).toBe(200);
    expect(await dataOf(response)).toMatchObject({ name: "Renamed", description: null });
    expect(auditLog).toMatchObject({
      oldObject: expect.objectContaining({ name: "Plan", description: "Old" }),
      newObject: expect.objectContaining({ name: "Renamed", description: null }),
    });
  });

  test.each([
    ["key", { key: "other_key" }],
    ["dataType", { dataType: "number" }],
  ])("a change to %s answers 422 read_only_field", async (field, body) => {
    const key = await insertKey();
    const response = await patch(keyAuth("writeA"), layout.directoryD, key.id, body);
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: field, code: "read_only_field" }),
    ]);
  });

  test("echoing the key and dataType back is a no-op", async () => {
    const key = await insertKey();
    const response = await patch(keyAuth("writeA"), layout.directoryD, key.id, {
      key: key.key,
      dataType: "string",
    });
    expect(response.status).toBe(200);
    expect((await dataOf(response)).updatedAt).toBe(key.updatedAt.toISOString());
  });

  test("a change to a default key answers 422 read_only_field", async () => {
    const response = await patch(keyAuth("writeA"), layout.directoryD, layout.emailKeyD, { name: "Mail" });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.[0]).toMatchObject({ code: "read_only_field" });
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: layout.emailKeyD } })).toMatchObject({
      name: "Email",
    });
  });

  test("a stale expectedUpdatedAt answers 409 and changes nothing", async () => {
    const key = await insertKey();
    const response = await patch(keyAuth("writeA"), layout.directoryD, key.id, {
      name: "Renamed",
      expectedUpdatedAt: new Date(key.updatedAt.getTime() - 60_000).toISOString(),
    });
    expect(await outcomeOf(response)).toEqual({ status: 409, code: "conflict" });
    expect((await problemOf(response)).details).toMatchObject({
      currentUpdatedAt: key.updatedAt.toISOString(),
    });
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).toMatchObject({
      name: "Plan",
    });
  });

  test("is audited from the key as the update found it under its lock", async () => {
    const key = await insertKey();
    const auditLog = {} as TV3AuditLog;
    let update: Promise<Response> | undefined;

    // A write holding the key changes its description; the rename, started meanwhile, must audit the key
    // it changed, not the one it read before the lock.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ContactAttributeKey" WHERE "id" = ${key.id} FOR UPDATE`;
        await tx.contactAttributeKey.update({
          where: { id: key.id },
          data: { description: "Changed meanwhile" },
        });
        update = patch(keyAuth("writeA"), layout.directoryD, key.id, { name: "Renamed" }, auditLog);
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect((await update)?.status).toBe(200);
    expect(auditLog).toMatchObject({
      oldObject: expect.objectContaining({ name: "Plan", description: "Changed meanwhile" }),
      newObject: expect.objectContaining({ name: "Renamed", description: "Changed meanwhile" }),
    });
  });

  test("the current expectedUpdatedAt goes through", async () => {
    const key = await insertKey();
    const response = await patch(keyAuth("writeA"), layout.directoryD, key.id, {
      name: "Renamed",
      expectedUpdatedAt: key.updatedAt.toISOString(),
    });
    expect(response.status).toBe(200);
  });
});

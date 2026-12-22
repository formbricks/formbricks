import { createId } from "@paralleldrive/cuid2";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TBaseFilters } from "@formbricks/types/segment";
import {
  attributeFilter,
  context,
  createSegment,
  groupedAttributeFilter,
  insertKey,
  insertSegment,
  keyAuth,
  layout,
  problemOf,
  remove,
  seed,
} from "@/app/api/v3/contact-attribute-keys/lib/__fixtures__/key-operations-integration";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { patchV3Segment } from "@/app/api/v3/segments/lib/segment-operations";
import { ZV3PatchSegmentBody } from "@/app/api/v3/segments/lib/write-schemas";
import { outcomeOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import {
  ContactAttributeKeyInUseError,
  deleteContactAttributeKey,
} from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { lockDirectoryAttributeKeys } from "@/modules/ee/contacts/segments/lib/attribute-key-use";

/**
 * Deleting an attribute key through the v3 operations (ENG-7746), and the in-use guard on a key delete
 * racing a segment write that adds the key.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("deleting an attribute key", () => {
  test("a default key answers 403 and stays", async () => {
    const response = await remove(keyAuth("writeA"), layout.directoryD, layout.emailKeyD);
    expect(response.status).toBe(403);
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: layout.emailKeyD } })).not.toBeNull();
  });

  test("a key segment filters use answers 409 naming the shared segments and counting the private ones", async () => {
    const key = await insertKey();
    const shared = await insertSegment([groupedAttributeFilter(key.key)], { title: "Pro users" });
    // A survey's own targeting, made by the directory's other workspace.
    await insertSegment([attributeFilter(key.key)], { isPrivate: true, workspaceId: layout.workspaceB });

    const response = await remove(keyAuth("writeA"), layout.directoryD, key.id);
    expect(await outcomeOf(response)).toEqual({ status: 409, code: "contact_attribute_key_in_use" });
    expect((await problemOf(response)).details).toEqual({
      segments: [{ id: shared, title: "Pro users" }],
      segmentCount: 1,
      surveyTargetingCount: 1,
    });
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).not.toBeNull();
  });

  test("a segment of another directory naming the same key doesn't block the delete", async () => {
    const key = await insertKey();
    await prisma.segment.create({
      data: {
        title: "Elsewhere",
        workspaceId: layout.workspaceC,
        directoryId: layout.directoryF,
        filters: [attributeFilter(key.key)] as TBaseFilters,
      },
    });
    expect((await remove(keyAuth("writeA"), layout.directoryD, key.id)).status).toBe(204);
  });

  test("removes the key and its values, audited with the key as it was", async () => {
    const key = await insertKey();
    const contact = await prisma.contact.create({
      data: { workspaceId: layout.workspaceA, directoryId: layout.directoryD },
    });
    await prisma.contactAttribute.create({
      data: { contactId: contact.id, attributeKeyId: key.id, value: "pro" },
    });
    const auditLog = {} as TV3AuditLog;

    const response = await remove(keyAuth("writeB"), layout.directoryD, key.id, auditLog);
    expect(response.status).toBe(204);
    expect(await prisma.contactAttribute.count({ where: { attributeKeyId: key.id } })).toBe(0);
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: key.id,
      oldObject: expect.objectContaining({ id: key.id, key: key.key }),
    });
  });

  test("is audited with the key as the delete found it under its lock", async () => {
    const key = await insertKey();
    const auditLog = {} as TV3AuditLog;
    let deletion: Promise<Response> | undefined;

    // A write holding the key renames it; the delete, started meanwhile, must audit what it removed.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ContactAttributeKey" WHERE "id" = ${key.id} FOR UPDATE`;
        await tx.contactAttributeKey.update({ where: { id: key.id }, data: { name: "Renamed" } });
        deletion = remove(keyAuth("writeA"), layout.directoryD, key.id, auditLog);
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect((await deletion)?.status).toBe(204);
    expect(auditLog.oldObject).toMatchObject({ id: key.id, name: "Renamed" });
  });

  test("the app's delete gets the same refusal", async () => {
    const key = await insertKey();
    await insertSegment([attributeFilter(key.key)]);
    await expect(deleteContactAttributeKey(key.id, layout.workspaceB)).rejects.toBeInstanceOf(
      ContactAttributeKeyInUseError
    );
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).not.toBeNull();
  });
});

describe("a key delete racing a segment write that adds the key", () => {
  test("a delete waits for a segment write holding the key, then refuses", async () => {
    const key = await insertKey();
    // The segment write holds the key before the delete starts, and goes on only once the delete waits.
    // The started delete comes back wrapped: returned bare, the transaction would await it and deadlock.
    const { deletion } = await prisma.$transaction(
      async (tx) => {
        expect(await lockDirectoryAttributeKeys(tx, layout.directoryD, [key.key])).toEqual(
          new Set([key.key])
        );
        const started = remove(keyAuth("writeA"), layout.directoryD, key.id);
        await waitForBlockOn(tx);
        await tx.segment.create({
          data: {
            title: "Committed while the delete waited",
            workspaceId: layout.workspaceA,
            directoryId: layout.directoryD,
            filters: [attributeFilter(key.key)] as TBaseFilters,
          },
        });
        return { deletion: started };
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect(await outcomeOf(await deletion)).toEqual({ status: 409, code: "contact_attribute_key_in_use" });
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).not.toBeNull();
  });

  test("a segment write waits for a delete holding the key, then refuses the gone key", async () => {
    const key = await insertKey();
    const segmentsBefore = await prisma.segment.count({ where: { directoryId: layout.directoryD } });
    // The delete holds the key before the segment write starts, and goes on only once that write waits.
    const { segment } = await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ContactAttributeKey" WHERE "id" = ${key.id} FOR UPDATE`;
        const started = createSegment(keyAuth("writeA"), key.key);
        await waitForBlockOn(tx);
        await tx.contactAttributeKey.delete({ where: { id: key.id } });
        return { segment: started };
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    const response = await segment;
    expect(response.status).toBe(422);
    expect(JSON.stringify((await problemOf(response)).invalid_params)).toContain(key.key);
    expect(await prisma.segment.count({ where: { directoryId: layout.directoryD } })).toBe(segmentsBefore);
  });

  test.each(["create", "update"] as const)(
    "a concurrent delete and segment %s never leave a segment naming a gone key",
    async (write) => {
      for (let round = 0; round < 5; round++) {
        const key = await insertKey();
        const segmentId = write === "update" ? await insertSegment([]) : undefined;
        const segmentWrite =
          segmentId === undefined
            ? createSegment(keyAuth("writeB"), key.key)
            : patchV3Segment({
                contactDirectoryId: layout.directoryD,
                segmentId,
                body: ZV3PatchSegmentBody.parse({ filters: [attributeFilter(key.key)] }),
                ...context(keyAuth("writeB")),
              });

        const [segmentOutcome, deleteOutcome] = await Promise.all([
          segmentWrite.then(outcomeOf),
          remove(keyAuth("writeA"), layout.directoryD, key.id).then(outcomeOf),
        ]);

        // Whichever side commits, the other is refused.
        const keyStillThere = (await prisma.contactAttributeKey.count({ where: { id: key.id } })) === 1;
        expect({ deleteOutcome, segmentStatus: segmentOutcome.status }).toEqual(
          keyStillThere
            ? {
                deleteOutcome: { status: 409, code: "contact_attribute_key_in_use" },
                segmentStatus: write === "create" ? 201 : 200,
              }
            : { deleteOutcome: { status: 204 }, segmentStatus: 422 }
        );
      }
    },
    60_000
  );
});

describe("two segment edits that would nest each other", () => {
  const segmentFilter = (segmentId: string) => ({
    id: createId(),
    connector: null,
    resource: {
      id: createId(),
      root: { type: "segment", segmentId },
      value: segmentId,
      qualifier: { operator: "userIsIn" },
    },
  });

  test("an edit that waited on the nested segment re-checks for a cycle under its locks", async () => {
    const first = await insertSegment([]);
    const second = await insertSegment([]);
    let edit: Promise<Response> | undefined;

    // An edit of `second` nesting `first` holds `second` and commits only once the edit of `first`, whose
    // pre-check saw `second` without that filter, waits on it.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Segment" WHERE "id" = ${second} FOR UPDATE`;
        await tx.segment.update({
          where: { id: second },
          data: { filters: [segmentFilter(first)] as TBaseFilters },
        });
        edit = patchV3Segment({
          contactDirectoryId: layout.directoryD,
          segmentId: first,
          body: ZV3PatchSegmentBody.parse({ filters: [segmentFilter(second)] }),
          ...context(keyAuth("writeB")),
        });
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    const response = await edit!;
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      detail: expect.stringContaining("Recursive segment filter"),
    });
    expect((await prisma.segment.findUnique({ where: { id: first } }))?.filters).toEqual([]);
  });
});

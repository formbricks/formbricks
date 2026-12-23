import { createId } from "@paralleldrive/cuid2";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import {
  attributeFilter,
  context,
  createSurvey,
  insertSegment,
  keyAuth,
  layout,
  nestedFilter,
  remove,
  seed,
} from "@/app/api/v3/segments/lib/__fixtures__/segment-operations-integration";
import { listV3Segments } from "@/app/api/v3/segments/lib/operations";
import { lockAddedFilterReferences } from "@/app/api/v3/segments/lib/segment-operation-shared";
import { outcomeOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";

/**
 * Deleting a segment and listing segments through the v3 operations (ENG-7746, ADR 0096), against real PostgreSQL and SpiceDB.
 * Seeding and helpers: `__fixtures__/segment-operations-integration.ts`.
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

describe("deleting a segment a concurrent write nests (ENG-7746)", () => {
  test("waits for a create holding the nested segment, then answers 409 segment_in_use", async () => {
    const nested = await insertSegment(layout.directoryD, layout.workspaceA, [
      attributeFilter("plan", "pro"),
    ]);
    const filters = [nestedFilter(nested)];
    let deletion: Promise<Response> | undefined;

    // The create's lock step, held: the nested segment `FOR KEY SHARE`, then the insert, uncommitted.
    await prisma.$transaction(
      async (tx) => {
        await lockAddedFilterReferences(tx, filters as never, [], layout.directoryD);
        await tx.segment.create({
          data: {
            title: `Nests ${createId()}`,
            isPrivate: false,
            workspaceId: layout.workspaceA,
            directoryId: layout.directoryD,
            filters: filters as never,
          },
        });
        deletion = remove(keyAuth("writeA"), layout.directoryD, nested);
        // The delete's `FOR UPDATE` on the nested segment queues behind the create's key-share lock.
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect(await outcomeOf(await (deletion as Promise<Response>))).toEqual({
      status: 409,
      code: "segment_in_use",
    });
    expect(await prisma.segment.findUnique({ where: { id: nested } })).not.toBeNull();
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

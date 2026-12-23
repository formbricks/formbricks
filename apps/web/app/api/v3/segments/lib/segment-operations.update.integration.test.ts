import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import {
  attributeFilter,
  create,
  createSurvey,
  dataOf,
  get,
  insertSegment,
  interactionFilter,
  keyAuth,
  layout,
  nestedFilter,
  patch,
  problemOf,
  seed,
  uniqueTitle,
} from "@/app/api/v3/segments/lib/__fixtures__/segment-operations-integration";
import { lockV3SurveySegmentTarget } from "@/app/api/v3/surveys/saved-segment-targeting";
import { outcomeOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";

/**
 * Updating a segment through the v3 single-segment operations (ENG-7746, ADR 0096), against real PostgreSQL and SpiceDB, including survey ids the caller can't see.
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

describe("a filter write re-checks surveys attached through nesting under its lock (ENG-7746)", () => {
  /** A child the patch rewrites, its parent nesting it, and a survey the API key can't see, so can't write. */
  const nestingWithRestrictedSurvey = async () => {
    const child = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    const parent = await insertSegment(layout.directoryD, layout.workspaceA, [nestedFilter(child)]);
    const restricted = await createSurvey(layout.workspaceA, {
      visibility: "restricted",
      ownerId: layout.owner,
    });
    return { child, parent, restricted };
  };

  /** Runs `attach` in a transaction held open until the patch of `child` is blocked on it, then commits. */
  const patchWhileAttaching = async (
    child: string,
    attach: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<void>
  ): Promise<Response> => {
    let update: Promise<Response> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await attach(tx);
        // The patch's pre-check runs meanwhile and doesn't see the uncommitted attach.
        update = patch(keyAuth("writeA"), layout.directoryD, child, {
          filters: [attributeFilter("plan", "enterprise")],
        });
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );
    return update as Promise<Response>;
  };

  const expectChildUnchanged = async (child: string) => {
    const stored = await prisma.segment.findUniqueOrThrow({ where: { id: child } });
    expect(JSON.stringify(stored.filters)).toContain('"pro"');
  };

  test("waits for an app or v1 save attaching an unwritable survey to a nesting segment, then answers 403", async () => {
    const { child, parent, restricted } = await nestingWithRestrictedSurvey();

    // As the app, v1 and v2 attach: only the survey row is written, so the parent is held by the foreign
    // key's `KEY SHARE` alone. The patch locks the parent `FOR UPDATE`, which waits for it.
    const response = await patchWhileAttaching(child, async (tx) => {
      await tx.survey.update({ where: { id: restricted }, data: { segmentId: parent } });
    });

    expect(response.status).toBe(403);
    await expectChildUnchanged(child);
    await prisma.survey.delete({ where: { id: restricted } });
  });

  test("waits for a v3 attach of an unwritable survey to a nesting segment, then answers 403", async () => {
    const { child, parent, restricted } = await nestingWithRestrictedSurvey();

    // As a v3 PATCH attaches a saved segment: the parent and its nested subtree `FOR SHARE`, then the link.
    const response = await patchWhileAttaching(child, async (tx) => {
      await lockV3SurveySegmentTarget(tx, {
        workspaceId: layout.workspaceA,
        segmentId: parent,
        directoryId: layout.directoryD,
        actor: { enforced: true, kind: "apiKey" },
      });
      await tx.survey.update({ where: { id: restricted }, data: { segmentId: parent } });
    });

    expect(response.status).toBe(403);
    await expectChildUnchanged(child);
    await prisma.survey.delete({ where: { id: restricted } });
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

  test("ENG-7539: a filter whose surveys are all hidden reads empty and is kept when sent back as read", async () => {
    const hidden = [layout.surveyARestricted, layout.surveyC];
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [interactionFilter(hidden)]);
    const auth = keyAuth("writeA");

    const read = await dataOf(await get(auth, layout.directoryD, id));
    expect(read.filters[0].resource.value.surveyIds).toEqual([]);

    const response = await patch(auth, layout.directoryD, id, {
      filters: [...read.filters, { ...attributeFilter("plan", "pro"), connector: "and" }],
    });

    expect(response.status).toBe(200);
    const stored = (await prisma.segment.findUniqueOrThrow({ where: { id } })).filters as unknown as {
      resource: { value: { surveyIds: string[] } };
    }[];
    expect(stored).toHaveLength(2);
    expect([...stored[0].resource.value.surveyIds].sort()).toEqual([...hidden].sort());
  });

  test("ENG-7539: any other survey-interaction filter naming no survey answers 422, and nothing changes", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [
      interactionFilter([layout.surveyA, layout.surveyARestricted]),
    ]);
    const auth = keyAuth("writeA");
    const [filter] = (await dataOf(await get(auth, layout.directoryD, id))).filters;
    const before = await prisma.segment.findUniqueOrThrow({ where: { id } });

    // A new filter with no survey, and the stored filter whose visible survey is dropped.
    for (const filters of [
      [filter, { ...interactionFilter([]), connector: "and" }],
      [{ ...filter, resource: { ...filter.resource, value: { ...filter.resource.value, surveyIds: [] } } }],
    ]) {
      const response = await patch(auth, layout.directoryD, id, { filters });
      expect(response.status).toBe(422);
    }
    expect((await prisma.segment.findUniqueOrThrow({ where: { id } })).filters).toEqual(before.filters);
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

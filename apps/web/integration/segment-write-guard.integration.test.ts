import {
  attributeFilters,
  createSurvey,
  directoryId,
  ids,
  memberId,
  nestedSegmentFilters,
  ownerId,
  workspaceId,
} from "./__mocks__/segment-write-guard-integration-setup";
import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import type { TBaseFilters } from "@formbricks/types/segment";
import { createDefaultAttributeKeys } from "@/integration/contact-directory-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import { SegmentSurveysChangedError } from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  deleteSegment,
  getExistingWorkspaceSurveyIds,
  getSurveyIdsTargetedThroughNesting,
  updateSegment,
} from "@/modules/ee/contacts/segments/lib/segments";

describe("getExistingWorkspaceSurveyIds (ENG-7269)", () => {
  test("admits the workspace-visible and the caller's own surveys, never another owner's restricted one", async () => {
    const found = await getExistingWorkspaceSurveyIds(
      workspaceId,
      [ids.visible, ids.restricted, ids.memberPrivate],
      buildVisibleSurveyWhere({
        enforced: true,
        isOrganizationAdmin: false,
        kind: "user",
        userId: memberId,
      })
    );

    expect([...found].sort((a, b) => a.localeCompare(b))).toEqual(
      [ids.memberPrivate, ids.visible].sort((a, b) => a.localeCompare(b))
    );
  });
});

describe("updateSegment's connected-survey guard (ENG-7269)", () => {
  test("writes while every connected survey is in the authorized set", async () => {
    const next = attributeFilters("next@example.com");

    const updated = await updateSegment(ids.target, { filters: next }, { connectedSurveyIds: [ids.visible] });

    expect(updated.filters).toEqual(next);
  });

  test("refuses the write when a survey outside the authorized set is connected, leaving the filters", async () => {
    const before = await prisma.segment.findUniqueOrThrow({
      where: { id: ids.target },
      select: { filters: true },
    });
    // A survey connected after the caller's authorization check — the window the conditional UPDATE closes.
    await prisma.segment.update({
      where: { id: ids.target },
      data: { surveys: { connect: { id: ids.restricted } } },
    });

    await expect(
      updateSegment(
        ids.target,
        { filters: attributeFilters("next@example.com") },
        {
          connectedSurveyIds: [ids.visible],
        }
      )
    ).rejects.toBeInstanceOf(SegmentSurveysChangedError);

    expect(
      await prisma.segment.findUniqueOrThrow({ where: { id: ids.target }, select: { filters: true } })
    ).toEqual(before);
  });

  test("a filter change lands only while the filters it was checked against are stored (ENG-7269)", async () => {
    const stored = (await prisma.segment.findUniqueOrThrow({ where: { id: ids.target } })).filters;

    await expect(
      updateSegment(
        ids.target,
        { filters: attributeFilters("next@example.com") },
        { connectedSurveyIds: [ids.visible], expectedFilters: attributeFilters("stale@example.com") }
      )
    ).rejects.toBeInstanceOf(SegmentSurveysChangedError);
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.target } })).filters).toEqual(stored);

    const next = attributeFilters("next@example.com");
    await expect(
      updateSegment(
        ids.target,
        { filters: next },
        { connectedSurveyIds: [ids.visible], expectedFilters: stored }
      )
    ).resolves.toMatchObject({ filters: next });
  });

  test("an empty authorized set only writes while the segment has no surveys", async () => {
    await expect(
      updateSegment(ids.target, { description: "blocked" }, { connectedSurveyIds: [] })
    ).rejects.toBeInstanceOf(SegmentSurveysChangedError);

    const unreferenced = await prisma.segment.create({
      data: { title: "Unreferenced", isPrivate: false, filters: [], workspaceId },
      select: { id: true },
    });
    await expect(
      updateSegment(unreferenced.id, { description: "allowed" }, { connectedSurveyIds: [] })
    ).resolves.toMatchObject({ description: "allowed" });
  });
});

describe("updateSegment's lock on the segment row (ENG-7746)", () => {
  // A filter write holds the keys its filters name, so the directory needs the `email` key they read.
  beforeEach(async () => {
    await createDefaultAttributeKeys(directoryId);
  });

  /**
   * A survey save that points a survey at the segment holds the survey's row and takes the segment's row
   * `FOR KEY SHARE` (the foreign key). A filter write that connects the same survey holds the segment's row
   * and then waits for the survey's. Locked `FOR UPDATE`, the segment row refuses that key-share lock and
   * the two deadlock (40P01); locked `FOR NO KEY UPDATE`, the survey save goes through and the write
   * connects the survey after it commits.
   */
  test("a filter write connecting a survey doesn't deadlock with a save pointing that survey at it", async () => {
    const surveyId = await createSurvey("Pointed at Control", "workspace", ownerId);
    const next = attributeFilters("next@example.com");
    let write: Promise<unknown> | undefined;

    const save = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Survey" WHERE "id" = ${surveyId} FOR UPDATE`;
        write = updateSegment(ids.control, { filters: next, surveys: [surveyId] });
        // Observed after `save` settles: keep a rejection (a deadlock victim) from going unhandled first.
        write.catch(() => undefined);
        // The write holds the segment's row and waits here for the survey's.
        await waitForBlockOn(tx);
        await tx.survey.update({ where: { id: surveyId }, data: { segmentId: ids.control } });
      },
      { timeout: 20_000, maxWait: 20_000 }
    );

    await expect(save).resolves.toBeUndefined();
    await expect(write).resolves.toMatchObject({ filters: next });
    expect(
      await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: { segmentId: true } })
    ).toEqual({ segmentId: ids.control });
  }, 60_000);

  /**
   * The second write must wait at the locked read of the stored filters, not only at its own UPDATE: a
   * weaker read lock (KEY SHARE) would also avoid the deadlock above, but would read filters another writer
   * is still changing, and exempt a key that writer dropped and a delete removed.
   */
  test("makes a second write of the segment wait at its locked read of the stored filters", async () => {
    const second = attributeFilters("second@example.com");
    let write: Promise<unknown> | undefined;
    let waitingQuery = "";
    const first = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Segment" WHERE "id" = ${ids.control} FOR NO KEY UPDATE`;
        write = updateSegment(ids.control, { filters: second });
        write.catch(() => undefined);
        // Throws if the second write never queues behind this one.
        await waitForBlockOn(tx);
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS "pid"`;
        const [waiting] = await prisma.$queryRaw<{ query: string }[]>`
          SELECT "query" FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids("pid"))`;
        waitingQuery = waiting?.query ?? "";
      },
      { timeout: 20_000, maxWait: 20_000 }
    );

    await expect(first).resolves.toBeUndefined();
    expect(waitingQuery).toMatch(/SELECT "filters" FROM "Segment" WHERE "id" = \$1 FOR NO KEY UPDATE/);
    await expect(write).resolves.toMatchObject({ filters: second });
  }, 60_000);
});

describe("deleteSegment's reference guard (ENG-7269)", () => {
  test("refuses to delete a segment another segment's filters read", async () => {
    const referencing = await prisma.segment.create({
      data: {
        title: "Referencing",
        isPrivate: false,
        filters: nestedSegmentFilters(ids.referenced),
        workspaceId,
      },
      select: { id: true },
    });

    await expect(deleteSegment(ids.referenced)).rejects.toThrow(
      new OperationNotAllowedError("Cannot delete a segment that another segment's filters use")
    );

    expect(await prisma.segment.findUnique({ where: { id: ids.referenced } })).not.toBeNull();
    expect(await prisma.segment.findUnique({ where: { id: referencing.id } })).not.toBeNull();
  });

  test("refuses a reference nested inside a filter group", async () => {
    await prisma.segment.create({
      data: {
        title: "Nested reference",
        isPrivate: false,
        filters: [
          {
            id: createId(),
            connector: null,
            resource: nestedSegmentFilters(ids.referenced),
          },
        ],
        workspaceId,
      },
    });

    await expect(deleteSegment(ids.referenced)).rejects.toBeInstanceOf(OperationNotAllowedError);
  });

  test("ignores a segment of another workspace that names it", async () => {
    const organizationId = (await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } }))
      .organizationId;
    const other = await prisma.workspace.create({ data: { name: "Other", organizationId } });
    await prisma.segment.create({
      data: {
        title: "Foreign reference",
        isPrivate: false,
        filters: nestedSegmentFilters(ids.referenced),
        workspaceId: other.id,
      },
    });

    await expect(deleteSegment(ids.referenced)).resolves.toMatchObject({ id: ids.referenced });
  });

  test("deletes a segment no other segment reads", async () => {
    await prisma.segment.create({
      data: {
        title: "Reads another segment",
        isPrivate: false,
        filters: nestedSegmentFilters(ids.control),
        workspaceId,
      },
    });

    await expect(deleteSegment(ids.referenced)).resolves.toMatchObject({ id: ids.referenced });
    expect(await prisma.segment.findUnique({ where: { id: ids.referenced } })).toBeNull();
  });
});

describe("getSurveyIdsTargetedThroughNesting (ENG-7269)", () => {
  const createSegment = async (title: string, filters: TBaseFilters, surveyId?: string) =>
    (
      await prisma.segment.create({
        data: {
          title,
          isPrivate: false,
          filters,
          workspaceId,
          ...(surveyId && { surveys: { connect: { id: surveyId } } }),
        },
        select: { id: true },
      })
    ).id;

  test("finds the surveys of every segment that nests it, through a chain and a nested group", async () => {
    // restricted ← outer ─nests (in a group)→ middle ─nests→ referenced; memberPrivate ← middle.
    const middle = await createSegment("Middle", nestedSegmentFilters(ids.referenced), ids.memberPrivate);
    await createSegment(
      "Outer",
      [{ id: createId(), connector: null, resource: nestedSegmentFilters(middle) }],
      ids.restricted
    );

    expect((await getSurveyIdsTargetedThroughNesting(ids.referenced)).sort()).toEqual(
      [ids.memberPrivate, ids.restricted].sort()
    );
  });

  test("ends on a cycle among other segments and leaves out the segment's own surveys", async () => {
    const first = await createSegment("First", nestedSegmentFilters(ids.target), ids.restricted);
    await prisma.segment.update({
      where: { id: ids.target },
      data: { filters: nestedSegmentFilters(first) },
    });

    // target ⇄ first: only `first`'s survey targets `target` through nesting; `target`'s own is excluded.
    expect(await getSurveyIdsTargetedThroughNesting(ids.target)).toEqual([ids.restricted]);
  });

  test("ignores segments of another workspace and segments that nest a different one", async () => {
    const otherWorkspace = await prisma.workspace.create({
      data: {
        name: "Other",
        organizationId: (await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } }))
          .organizationId,
      },
      select: { id: true },
    });
    await prisma.segment.create({
      data: {
        title: "Foreign",
        isPrivate: false,
        filters: nestedSegmentFilters(ids.referenced),
        workspaceId: otherWorkspace.id,
      },
    });
    await createSegment("Nests control", nestedSegmentFilters(ids.control), ids.restricted);

    expect(await getSurveyIdsTargetedThroughNesting(ids.referenced)).toEqual([]);
  });
});

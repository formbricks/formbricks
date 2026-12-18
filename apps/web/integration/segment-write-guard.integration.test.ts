import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import type { TBaseFilter, TBaseFilters, TSegmentFilter } from "@formbricks/types/segment";
import { V3SurveyTargetingChangedError, setV3SurveySegmentFilters } from "@/app/api/v3/surveys/targeting";
import { assertV3OwnSegmentNotNestedElsewhere } from "@/app/api/v3/surveys/targeting";
import {
  createDefaultAttributeKeys,
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import {
  assertNoAddedPrivateSegmentReferences,
  collectNestedSegmentIds,
} from "@/modules/ee/contacts/segments/lib/helper";
import { SegmentSurveysChangedError } from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  createSegment,
  deletePrivateSegmentIfUnused,
  deleteSegment,
  getExistingWorkspaceSurveyIds,
  getSurveyIdsTargetedThroughNesting,
  isNestedByAnotherSegment,
  lockSegmentsNestingSegmentInItsScope,
  resetSegmentInSurvey,
  updateSegment,
} from "@/modules/ee/contacts/segments/lib/segments";

/**
 * ENG-7269 against real Postgres: a segment write must answer for every survey the segment is connected
 * to, not only the ids the request names; and deleting a segment another segment's filter reads must be
 * refused instead of leaving a dangling reference. The unit suites mock Prisma, so only a real database
 * shows that the conditional UPDATE's relation filter matches the rows it claims to, and that the
 * visibility-scoped lookup admits exactly the surveys `survey.write` would.
 *
 * Fixture: `visible` is a workspace-visible app survey, `restricted` a restricted one owned by someone
 * else, `memberPrivate` a restricted one owned by the member. `target` is the shared segment under test.
 */

/** A filter whose resource is a single condition, not a nested group: its `resource` spreads as an object. */
type TLeafFilter = Omit<TBaseFilter, "resource"> & { resource: TSegmentFilter };

const attributeFilters = (value: string): TLeafFilter[] => [
  {
    id: createId(),
    connector: null,
    resource: {
      id: createId(),
      root: { type: "attribute", contactAttributeKey: "email" },
      qualifier: { operator: "equals" },
      value,
    },
  },
];

const nestedSegmentFilters = (segmentId: string): TBaseFilters => [
  {
    id: createId(),
    connector: null,
    resource: {
      id: createId(),
      root: { type: "segment", segmentId },
      qualifier: { operator: "userIsIn" },
      value: "",
    },
  },
];

let workspaceId: string;
let organizationId: string;
let directoryId: string;
let ownerId: string;
let memberId: string;
const ids = { visible: "", restricted: "", memberPrivate: "", target: "", referenced: "", control: "" };

const createSurvey = async (
  name: string,
  visibility: "restricted" | "workspace",
  owner: string
): Promise<string> =>
  (
    await prisma.survey.create({
      data: { name, type: "app", status: "inProgress", visibility, ownerId: owner, workspaceId },
      select: { id: true },
    })
  ).id;

beforeEach(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "ENG-7269 Org" } });
  organizationId = organization.id;
  // On a contact directory, as every workspace that uses segments is: its segments get the directory's id.
  ({ workspaceId, directoryId } = await createWorkspaceWithContactDirectory(
    organizationId,
    "ENG-7269 Workspace"
  ));
  ownerId = (await prisma.user.create({ data: { name: "Owner", email: "owner@eng7269.test" } })).id;
  memberId = (await prisma.user.create({ data: { name: "Member", email: "member@eng7269.test" } })).id;

  ids.visible = await createSurvey("Visible", "workspace", ownerId);
  ids.restricted = await createSurvey("Restricted", "restricted", ownerId);
  ids.memberPrivate = await createSurvey("Member's own", "restricted", memberId);

  ids.target = (
    await prisma.segment.create({
      data: {
        title: "Target",
        isPrivate: false,
        filters: attributeFilters("old@example.com"),
        workspaceId,
        surveys: { connect: { id: ids.visible } },
      },
      select: { id: true },
    })
  ).id;

  ids.referenced = (
    await prisma.segment.create({
      data: { title: "Referenced", isPrivate: false, filters: [], workspaceId },
      select: { id: true },
    })
  ).id;

  ids.control = (
    await prisma.segment.create({
      data: { title: "Control", isPrivate: false, filters: [], workspaceId },
      select: { id: true },
    })
  ).id;
});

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

// ENG-7797: an app filter edit locks the segments that nest the edited one, in the scope
// `getSurveyIdsTargetedThroughNesting` reads, so a survey attached to one of them waits for the edit.
describe("lockSegmentsNestingSegmentInItsScope (ENG-7797)", () => {
  test("locks exactly the segments that nest it, in its directory", async () => {
    const parent = (
      await prisma.segment.create({
        data: {
          title: "Parent",
          isPrivate: false,
          filters: nestedSegmentFilters(ids.referenced),
          workspaceId,
        },
        select: { id: true },
      })
    ).id;
    const { workspaceId: elsewhereId } = await createWorkspaceWithContactDirectory(
      organizationId,
      "Elsewhere"
    );
    await prisma.segment.create({
      data: {
        title: "Names it from another directory",
        isPrivate: false,
        filters: nestedSegmentFilters(ids.referenced),
        workspaceId: elsewhereId,
      },
    });

    const locked = await prisma.$transaction((tx) =>
      lockSegmentsNestingSegmentInItsScope(tx, ids.referenced)
    );

    // `control` nests nothing and `target` nests nothing: neither is locked.
    expect(locked).toEqual([parent]);
  });

  test("makes a survey attach to a nesting segment wait until the edit commits", async () => {
    const parent = (
      await prisma.segment.create({
        data: {
          title: "Parent",
          isPrivate: false,
          filters: nestedSegmentFilters(ids.referenced),
          workspaceId,
        },
        select: { id: true },
      })
    ).id;
    let attach: Promise<unknown> | undefined;
    let surveysSeenUnderLock: string[] = [];

    await prisma.$transaction(
      async (tx) => {
        expect(await lockSegmentsNestingSegmentInItsScope(tx, ids.referenced)).toEqual([parent]);
        // Another user attaches a survey to the parent, as a survey save does through `Survey.segmentId`.
        attach = prisma.survey.update({ where: { id: ids.restricted }, data: { segmentId: parent } });
        attach.catch(() => undefined);
        await waitForBlockOn(tx);
        surveysSeenUnderLock = await getSurveyIdsTargetedThroughNesting(ids.referenced, tx);
      },
      { timeout: 20_000, maxWait: 20_000 }
    );

    // The attach waited for the lock, so the re-check under it saw the parent with no survey yet.
    expect(surveysSeenUnderLock).toEqual([]);
    await attach;
    expect(await getSurveyIdsTargetedThroughNesting(ids.referenced)).toEqual([ids.restricted]);
  }, 60_000);
});

describe("setV3SurveySegmentFilters' own-private guard (ENG-7269)", () => {
  // The PATCH reaches this write only for a segment it read as the survey's own private one; a survey on
  // any other segment is detached instead (ENG-7746). So every guard miss is a race, answered 409: the
  // re-read shows the survey on a segment it doesn't own alone, and filters sent then detach it.
  test("writes the survey's own private segment and never one another survey uses", async () => {
    const own = await prisma.segment.create({
      data: {
        title: ids.restricted,
        isPrivate: true,
        filters: [],
        workspaceId,
        surveys: { connect: { id: ids.restricted } },
      },
      select: { id: true },
    });
    const next = attributeFilters("v3@example.com");

    const v3Write = (
      segmentId: string,
      ownerSurveyId: string,
      filters: TBaseFilters,
      storedFilters: unknown
    ) => setV3SurveySegmentFilters({ segmentId, ownerSurveyId, workspaceId, filters, storedFilters });

    // A write checked against filters that are no longer stored is a conflict, and writes nothing.
    await expect(
      v3Write(own.id, ids.restricted, next, attributeFilters("stale@example.com"))
    ).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: own.id } })).filters).toEqual([]);

    await v3Write(own.id, ids.restricted, next, []);
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: own.id } })).filters).toEqual(next);

    // A survey moved to another segment since the read doesn't write the one it left.
    await prisma.survey.update({ where: { id: ids.restricted }, data: { segmentId: null } });
    await expect(v3Write(own.id, ids.restricted, [], next)).rejects.toBeInstanceOf(
      V3SurveyTargetingChangedError
    );
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: own.id } })).filters).toEqual(next);
    await prisma.survey.update({ where: { id: ids.restricted }, data: { segmentId: own.id } });

    // A private segment another survey was connected to since the read is no longer this survey's own.
    await prisma.segment.update({
      where: { id: own.id },
      data: { surveys: { connect: { id: ids.memberPrivate } } },
    });
    await expect(v3Write(own.id, ids.restricted, [], next)).rejects.toBeInstanceOf(
      V3SurveyTargetingChangedError
    );
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: own.id } })).filters).toEqual(next);

    // `target` is shared and used by `visible`: even handed its id, the write must not touch it.
    const before = await prisma.segment.findUniqueOrThrow({ where: { id: ids.target } });
    await expect(v3Write(ids.target, ids.visible, next, before.filters)).rejects.toBeInstanceOf(
      V3SurveyTargetingChangedError
    );
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.target } })).filters).toEqual(
      before.filters
    );
  });
});

describe("nesting a private segment (ENG-7269)", () => {
  test("refuses an added reference to a survey's private segment, and accepts a shared or a stored one", async () => {
    const privateSegment = await prisma.segment.create({
      data: {
        title: ids.restricted,
        isPrivate: true,
        filters: [],
        workspaceId,
        surveys: { connect: { id: ids.restricted } },
      },
      select: { id: true },
    });
    const namesPrivate = nestedSegmentFilters(privateSegment.id);

    await expect(
      assertNoAddedPrivateSegmentReferences(namesPrivate, [], workspaceId, directoryId)
    ).rejects.toThrow("A segment filter can't use a survey's own targeting segment");
    await expect(
      assertNoAddedPrivateSegmentReferences(
        nestedSegmentFilters(ids.referenced),
        [],
        workspaceId,
        directoryId
      )
    ).resolves.toBeUndefined();
    await expect(
      assertNoAddedPrivateSegmentReferences(namesPrivate, namesPrivate, workspaceId, directoryId)
    ).resolves.toBeUndefined();
  });
});

describe("a private segment nested before the rule (ENG-7269)", () => {
  test("its own survey's v3 PATCH and reset may not change it while another segment nests it", async () => {
    const privateSegment = await prisma.segment.create({
      data: {
        title: ids.restricted,
        isPrivate: true,
        filters: attributeFilters("own@example.com"),
        workspaceId,
        surveys: { connect: { id: ids.restricted } },
      },
      select: { id: true },
    });
    // Written straight to the database: no write path accepts this nesting any more.
    await prisma.segment.update({
      where: { id: ids.target },
      data: { filters: nestedSegmentFilters(privateSegment.id) },
    });

    await expect(assertV3OwnSegmentNotNestedElsewhere(privateSegment.id)).rejects.toMatchObject({
      invalidParams: [{ name: "targeting.filters" }],
    });
    await expect(resetSegmentInSurvey(ids.restricted)).rejects.toThrow(
      "This survey's targeting is used inside another segment"
    );
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: privateSegment.id } })).filters).toEqual(
      attributeFilters("own@example.com").map((filter) => ({
        ...filter,
        id: expect.any(String),
        resource: { ...filter.resource, id: expect.any(String) },
      }))
    );

    // Nor can the editor's first-save path, which writes the survey's private segment by its title.
    await expect(
      createSegment(
        {
          workspaceId,
          surveyId: ids.restricted,
          title: ids.restricted,
          isPrivate: true,
          filters: attributeFilters("rewritten@example.com"),
        },
        { expectedDirectoryId: directoryId }
      )
    ).rejects.toThrow("This survey's targeting is used inside another segment");

    // Once nothing nests it, the survey owns its targeting again.
    await prisma.segment.update({ where: { id: ids.target }, data: { filters: [] } });
    await expect(assertV3OwnSegmentNotNestedElsewhere(privateSegment.id)).resolves.toBeUndefined();
  });
});

describe("deletePrivateSegmentIfUnused (ENG-7269)", () => {
  const createPrivate = async (title: string, surveyId?: string) =>
    (
      await prisma.segment.create({
        data: {
          title,
          isPrivate: true,
          filters: [],
          workspaceId,
          ...(surveyId && { surveys: { connect: { id: surveyId } } }),
        },
        select: { id: true },
      })
    ).id;

  test("deletes an unused private segment, and keeps a linked, a nested or a shared one", async () => {
    const unused = await createPrivate("unused-private");
    const linked = await createPrivate(ids.memberPrivate, ids.memberPrivate);
    const nested = await createPrivate("nested-private");
    await prisma.segment.update({
      where: { id: ids.target },
      data: { filters: nestedSegmentFilters(nested) },
    });

    expect(await deletePrivateSegmentIfUnused(unused, workspaceId)).toBe(true);
    expect(await deletePrivateSegmentIfUnused(linked, workspaceId)).toBe(false);
    expect(await deletePrivateSegmentIfUnused(nested, workspaceId)).toBe(false);
    expect(await deletePrivateSegmentIfUnused(ids.control, workspaceId)).toBe(false);

    const left = await prisma.segment.findMany({
      where: { id: { in: [unused, linked, nested, ids.control] } },
      select: { id: true },
    });
    expect(left.map((segment) => segment.id).sort()).toEqual([linked, nested, ids.control].sort());
  });

  test("ignores its own filters and another workspace's segments, and never deletes across workspaces", async () => {
    const organizationId = (await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } }))
      .organizationId;
    const other = await prisma.workspace.create({ data: { name: "Other", organizationId } });
    const selfNesting = await createPrivate("self-nesting");
    await prisma.segment.update({
      where: { id: selfNesting },
      data: { filters: nestedSegmentFilters(selfNesting) },
    });
    const nestedFromElsewhere = await createPrivate("nested-from-elsewhere");
    await prisma.segment.create({
      data: {
        title: "Foreign nesting",
        isPrivate: false,
        filters: nestedSegmentFilters(nestedFromElsewhere),
        workspaceId: other.id,
      },
    });
    const foreign = await prisma.segment.create({
      data: { title: "foreign-private", isPrivate: true, filters: [], workspaceId: other.id },
      select: { id: true },
    });

    expect(await deletePrivateSegmentIfUnused(selfNesting, workspaceId)).toBe(true);
    expect(await deletePrivateSegmentIfUnused(nestedFromElsewhere, workspaceId)).toBe(true);
    expect(await deletePrivateSegmentIfUnused(foreign.id, workspaceId)).toBe(false);
    expect(await prisma.segment.findUnique({ where: { id: foreign.id } })).not.toBeNull();
  });
});

describe("what nests a segment: code and database agree (ENG-7269)", () => {
  test.each([
    ["a well-formed segment filter", (id: string) => nestedSegmentFilters(id), true],
    ["a malformed node with a string id", (id: string) => [{ type: "segment", segmentId: id }], true],
    ["an id wrapped in an array", (id: string) => [{ type: "segment", segmentId: [id] }], false],
    ["a type wrapped in an array", (id: string) => [{ type: ["segment"], segmentId: id }], false],
  ])("%s", async (_label, tree, nests) => {
    const target = ids.referenced;
    await prisma.segment.update({
      where: { id: ids.control },
      data: { filters: tree(target) as never, surveys: { connect: { id: ids.restricted } } },
    });

    expect(collectNestedSegmentIds(tree(target)).has(target)).toBe(nests);
    expect(await isNestedByAnotherSegment(target)).toBe(nests);
    // The nesting-survey lookup's own path agrees too.
    expect(await getSurveyIdsTargetedThroughNesting(target)).toEqual(nests ? [ids.restricted] : []);
  });
});

// Decision 24: a shared segment of the directory can be made in any of its workspaces, so what nests a
// segment is looked for in its directory, not in the workspace that made it.
describe("nesting across the workspaces of a contact directory", () => {
  test("counts a segment made in another workspace of the directory, and its surveys", async () => {
    const otherWorkspaceId = await createWorkspaceOnContactDirectory(organizationId, directoryId);
    const otherSurvey = await prisma.survey.create({
      data: { name: "Other", type: "app", status: "inProgress", workspaceId: otherWorkspaceId },
      select: { id: true },
    });
    await prisma.segment.create({
      data: {
        title: "Nests from another workspace",
        isPrivate: false,
        filters: nestedSegmentFilters(ids.referenced),
        workspaceId: otherWorkspaceId,
        surveys: { connect: { id: otherSurvey.id } },
      },
    });

    expect(await isNestedByAnotherSegment(ids.referenced)).toBe(true);
    expect(await getSurveyIdsTargetedThroughNesting(ids.referenced)).toEqual([otherSurvey.id]);
    await expect(deleteSegment(ids.referenced)).rejects.toThrow(OperationNotAllowedError);
  });

  test("ignores a segment of another directory that names it", async () => {
    const { workspaceId: elsewhereId } = await createWorkspaceWithContactDirectory(
      organizationId,
      "Elsewhere"
    );
    await prisma.segment.create({
      data: {
        title: "Names it from another directory",
        isPrivate: false,
        filters: nestedSegmentFilters(ids.referenced),
        workspaceId: elsewhereId,
      },
    });

    expect(await isNestedByAnotherSegment(ids.referenced)).toBe(false);
    expect(await getSurveyIdsTargetedThroughNesting(ids.referenced)).toEqual([]);
  });
});

describe("reset of a private segment other surveys also use (ENG-7269)", () => {
  test("is refused, and leaves its filters", async () => {
    const shared = await prisma.segment.create({
      data: {
        title: ids.memberPrivate,
        isPrivate: true,
        filters: attributeFilters("kept@example.com"),
        workspaceId,
        surveys: { connect: [{ id: ids.memberPrivate }, { id: ids.restricted }] },
      },
      select: { id: true, filters: true },
    });

    await expect(resetSegmentInSurvey(ids.memberPrivate)).rejects.toThrow(
      "This survey's targeting segment is also used by other surveys"
    );
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: shared.id } })).filters).toEqual(
      shared.filters
    );
  });
});

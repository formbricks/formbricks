import {
  attributeFilters,
  directoryId,
  ids,
  nestedSegmentFilters,
  organizationId,
  workspaceId,
} from "./__mocks__/segment-write-guard-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import type { TBaseFilters } from "@formbricks/types/segment";
import { V3SurveyTargetingChangedError, setV3SurveySegmentFilters } from "@/app/api/v3/surveys/targeting";
import { assertV3OwnSegmentNotNestedElsewhere } from "@/app/api/v3/surveys/targeting";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import {
  assertNoAddedPrivateSegmentReferences,
  collectNestedSegmentIds,
} from "@/modules/ee/contacts/segments/lib/helper";
import {
  createSegment,
  deletePrivateSegmentIfUnused,
  deleteSegment,
  getSurveyIdsTargetedThroughNesting,
  isNestedByAnotherSegment,
  lockSegmentsNestingSegmentInItsScope,
  resetSegmentInSurvey,
} from "@/modules/ee/contacts/segments/lib/segments";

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
    const workspaceOrganizationId = (await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } }))
      .organizationId;
    const other = await prisma.workspace.create({
      data: { name: "Other", organizationId: workspaceOrganizationId },
    });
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

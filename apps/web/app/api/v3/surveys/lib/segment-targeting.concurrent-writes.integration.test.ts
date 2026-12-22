import {
  createSurveyOnOwnSegment,
  ids,
  instance,
  invalidParamsOf,
  planIsPro,
  segmentIdOf,
  target,
  writeKeyOnA,
} from "./__mocks__/segment-targeting-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { deleteV3Segment } from "@/app/api/v3/segments/lib/segment-operations";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import {
  OWN_SEGMENT_TAKEN_IN_DIRECTORY_MESSAGE,
  lockV3SurveySegmentTarget,
} from "../saved-segment-targeting";
import { resolveV3SurveyTargetingActor } from "../visibility-context";

describe("an attach holds the saved segment and what it nests until it commits (ENG-7746)", () => {
  const sharedSegmentInD = (filters: unknown[] = []) =>
    prisma.segment
      .create({
        data: {
          title: `Held ${Math.random().toString(36).slice(2)}`,
          isPrivate: false,
          workspaceId: ids.workspaceA,
          directoryId: ids.directoryD,
          filters: filters as never,
        },
        select: { id: true },
      })
      .then(({ id }) => id);

  test("a segment delete waits for an attach holding the segment, then answers 409 segment_in_use", async () => {
    const { surveyId } = await createSurveyOnOwnSegment();
    const segmentId = await sharedSegmentInD();
    const actor = await resolveV3SurveyTargetingActor(sessionOf(ids.owner), ids.organization);
    let deletion: Promise<Response> | undefined;

    // The attach's write step, held: the locks, then the connect, uncommitted.
    await prisma.$transaction(
      async (tx) => {
        await lockV3SurveySegmentTarget(tx, {
          workspaceId: ids.workspaceA,
          segmentId,
          directoryId: ids.directoryD,
          actor,
        });
        await tx.survey.update({ where: { id: surveyId }, data: { segmentId } });
        deletion = deleteV3Segment({
          contactDirectoryId: ids.directoryD,
          segmentId,
          authentication: sessionOf(ids.owner),
          requestId: "req",
          instance,
        });
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect(await outcomeOf(await (deletion as Promise<Response>))).toEqual({
      status: 409,
      code: "segment_in_use",
    });
    expect(await prisma.segment.findUnique({ where: { id: segmentId } })).not.toBeNull();
    expect(await segmentIdOf(surveyId)).toBe(segmentId);
  });

  test("a filter edit committed after the checks, reading a survey hidden from the caller, refuses the attach", async () => {
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment();
    const segmentId = await sharedSegmentInD();
    // An API key can't see a restricted survey, so may not target with filters that read it (ENG-6870).
    const hidden = await prisma.survey.create({
      data: {
        name: "Hidden",
        type: "app",
        status: "inProgress",
        workspaceId: ids.workspaceA,
        visibility: "restricted",
        ownerId: ids.owner,
      },
      select: { id: true },
    });
    const readsHidden = [
      {
        id: "clfilterhidden00000000001",
        connector: null,
        resource: {
          id: "clresrchidden000000000001",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveSeen" },
          value: { surveyScope: "specific", surveyIds: [hidden.id], within: { amount: 30, unit: "days" } },
        },
      },
    ];
    let attach: Promise<Response> | undefined;

    // A segment edit holding the row: its new filters are uncommitted while the attach checks the old ones,
    // then the attach's lock waits for it and re-checks what it committed.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Segment" WHERE "id" = ${segmentId} FOR UPDATE`;
        await tx.segment.update({ where: { id: segmentId }, data: { filters: readsHidden as never } });
        attach = target(surveyId, { segmentId }, writeKeyOnA());
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    const response = await (attach as Promise<Response>);
    expect(response.status).toBe(422);
    expect(await invalidParamsOf(response)).toEqual(["targeting.segmentId"]);
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
    await prisma.survey.delete({ where: { id: hidden.id } });
  });
});

describe("filters on a survey whose own segment is in the directory its workspace left (ENG-7746)", () => {
  /** A workspace on directory D1, whose survey's own segment stays in D1 when the workspace moves on. */
  const surveyLeftBehind = async (name: string) => {
    const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(ids.organization, name);
    await synchronizeAuthzedIntegrationFixture();
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment(workspaceId);
    // Targeted in D1, so empty filters are a change.
    await prisma.segment.update({ where: { id: ownSegmentId }, data: { filters: [planIsPro] } });
    return { workspaceId, leftDirectoryId: directoryId, surveyId, ownSegmentId };
  };

  test("moves the own segment into the workspace's new directory with the filters", async () => {
    const { workspaceId, leftDirectoryId, surveyId, ownSegmentId } = await surveyLeftBehind("Moved");
    // Unlinked with `keep`, then linked to another directory: the survey keeps its segment in D1.
    const next = await prisma.contactDirectory.create({
      data: { organizationId: ids.organization, name: "Next", matchingKey: "email" },
      select: { id: true },
    });
    await prisma.contactAttributeKey.create({ data: { key: "plan", name: "Plan", directoryId: next.id } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { contactDirectoryId: next.id } });

    const planIsTeam = { ...planIsPro, resource: { ...planIsPro.resource, value: "team" } };
    const response = await target(surveyId, { filters: [planIsTeam] });

    expect(await outcomeOf(response)).toEqual({ status: 200 });
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
    expect(
      await prisma.segment.findMany({
        where: { title: surveyId },
        select: { id: true, directoryId: true, filters: true },
      })
    ).toEqual([{ id: ownSegmentId, directoryId: next.id, filters: [planIsTeam] }]);
    expect(await prisma.segment.count({ where: { directoryId: leftDirectoryId } })).toBe(0);
  });

  test("on a workspace left with no directory, never rewrites the segment inside the directory it left", async () => {
    const { workspaceId, leftDirectoryId, surveyId, ownSegmentId } = await surveyLeftBehind("Unlinked");
    await prisma.workspace.update({ where: { id: workspaceId }, data: { contactDirectoryId: null } });

    const response = await target(surveyId, { filters: [] });

    expect(await outcomeOf(response)).toEqual({ status: 200 });
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
    expect(
      await prisma.segment.findUniqueOrThrow({ where: { id: ownSegmentId }, select: { directoryId: true } })
    ).toEqual({ directoryId: null });
    expect(await prisma.segment.count({ where: { directoryId: leftDirectoryId } })).toBe(0);
  });

  test("refuses while a segment of the directory it left nests it, changing nothing", async () => {
    const { workspaceId, leftDirectoryId, surveyId, ownSegmentId } = await surveyLeftBehind("Nested");
    const nestedBy = await prisma.segment.create({
      data: {
        title: "Nests the own segment",
        workspaceId,
        directoryId: leftDirectoryId,
        filters: [
          {
            id: "clfilternest000000000001",
            connector: null,
            resource: {
              id: "clresrcnest0000000000001",
              root: { type: "segment", segmentId: ownSegmentId },
              qualifier: { operator: "userIsIn" },
              value: ownSegmentId,
            },
          },
        ],
      },
      select: { id: true },
    });
    const next = await prisma.contactDirectory.create({
      data: { organizationId: ids.organization, name: "Next nested", matchingKey: "email" },
      select: { id: true },
    });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { contactDirectoryId: next.id } });

    const response = await target(surveyId, { filters: [] });

    expect(response.status).toBe(422);
    expect(
      await prisma.segment.findUniqueOrThrow({ where: { id: ownSegmentId }, select: { directoryId: true } })
    ).toEqual({ directoryId: leftDirectoryId });
    await prisma.segment.delete({ where: { id: nestedBy.id } });
  });

  test("refuses with a lasting 422 when the new directory already holds a segment titled for the survey", async () => {
    const { workspaceId, leftDirectoryId, surveyId, ownSegmentId } = await surveyLeftBehind("Taken");
    const next = await prisma.contactDirectory.create({
      data: { organizationId: ids.organization, name: "Next taken", matchingKey: "email" },
      select: { id: true },
    });
    const other = await prisma.workspace.create({
      data: { name: "Other on next", organizationId: ids.organization, contactDirectoryId: next.id },
      select: { id: true },
    });
    // A stale private segment keyed by the survey's id, already in the directory the survey moves to.
    await prisma.segment.create({
      data: { title: surveyId, isPrivate: true, filters: [], workspaceId: other.id, directoryId: next.id },
    });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { contactDirectoryId: next.id } });

    const response = await target(surveyId, { filters: [] });

    expect(response.status).toBe(422);
    expect(JSON.stringify(await response.json())).toContain(OWN_SEGMENT_TAKEN_IN_DIRECTORY_MESSAGE);
    expect(
      await prisma.segment.findUniqueOrThrow({ where: { id: ownSegmentId }, select: { directoryId: true } })
    ).toEqual({ directoryId: leftDirectoryId });
  });
});

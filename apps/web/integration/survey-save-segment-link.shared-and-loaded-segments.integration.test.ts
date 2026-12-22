import {
  BLOCKS,
  EMAIL_FILTER,
  ids,
  loadSurvey,
  member,
  seed,
  segmentIdOf,
  workspaceId,
} from "./__mocks__/survey-save-segment-link-integration-setup";
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { createSurvey, loadNewSegmentInSurvey, updateSurvey } from "@/lib/survey/service";

describe("a survey save changes only its own survey's targeting (ENG-6957)", () => {
  beforeEach(async () => {
    await resetDb();
    await seed();
  });

  test("surveys already on the segment stay on it", async () => {
    await prisma.survey.update({ where: { id: ids.R }, data: { segmentId: ids.shared } });
    await prisma.survey.update({ where: { id: ids.W }, data: { segmentId: ids.shared } });
    const w = await loadSurvey(ids.W);
    expect(w.segment?.surveys.sort()).toEqual([ids.W, ids.R].sort());

    await updateSurvey(w, { targetingActor: member() });

    expect(await segmentIdOf(ids.W)).toBe(ids.shared);
    expect(await segmentIdOf(ids.R)).toBe(ids.shared);
  });

  // A private segment another survey also uses is not the saver's alone, so it is neither written nor
  // deleted by the saver's survey.
  test("a private segment another survey also uses is not written, and survives leaving app targeting", async () => {
    await prisma.survey.update({ where: { id: ids.R }, data: { segmentId: ids.segmentW } });
    const w = await loadSurvey(ids.W);

    await updateSurvey(
      { ...w, segment: { ...w.segment!, filters: EMAIL_FILTER } as never },
      { targetingActor: member() }
    );
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } })).filters).toEqual([]);

    await updateSurvey({ ...(await loadSurvey(ids.W)), type: "link" }, { targetingActor: member() });

    expect(await segmentIdOf(ids.W)).toBeNull();
    expect(await segmentIdOf(ids.R)).toBe(ids.segmentW);
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentW } })).not.toBeNull();
  });

  // ADR 0069: a published survey's save lands only on the revision it read. The save's own targeting
  // write moves `updatedAt` too, and must not read as another save having won (409).
  test("a published app survey's save changes its targeting without refusing itself", async () => {
    // A live app survey needs a trigger to be saved with a non-draft status.
    const actionClass = await prisma.actionClass.create({
      data: { name: "Opened", type: "code", key: "opened", workspaceId },
      select: { id: true },
    });
    await prisma.survey.update({
      where: { id: ids.W },
      data: { status: "inProgress", triggers: { create: { actionClassId: actionClass.id } } },
    });

    // Linking a shared segment writes the survey row.
    const w = await loadSurvey(ids.W);
    await updateSurvey(
      { ...w, segment: { ...w.segment!, id: ids.shared, surveys: [ids.W] } },
      { targetingActor: member() }
    );
    expect(await segmentIdOf(ids.W)).toBe(ids.shared);

    // So does leaving app targeting.
    await updateSurvey({ ...(await loadSurvey(ids.W)), type: "link" }, { targetingActor: member() });
    expect(await segmentIdOf(ids.W)).toBeNull();
  });

  // ENG-6870 on the link path: the survey is targeted with the shared segment's stored tree, so a member
  // may not link it to a segment that reads a Restricted survey.
  test("a member cannot link their survey to a shared segment that reads a Restricted survey", async () => {
    await prisma.segment.update({
      where: { id: ids.shared },
      data: {
        filters: [
          {
            id: "clfilter00000000000006959",
            connector: null,
            resource: {
              id: "clresrc000000000000006959",
              root: { type: "surveyInteraction" },
              qualifier: { operator: "haveCompleted" },
              value: { surveyScope: "specific", surveyIds: [ids.R], within: { amount: 30, unit: "days" } },
            },
          },
        ],
      },
    });
    const w = await loadSurvey(ids.W);
    const shared = await prisma.segment.findUniqueOrThrow({ where: { id: ids.shared } });

    await expect(
      updateSurvey(
        { ...w, segment: { ...shared, description: "", filters: [], surveys: [ids.W] } },
        { targetingActor: member() }
      )
    ).rejects.toMatchObject({ name: "InvalidInputError" });

    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
  });

  // Load Segment (`loadNewSegmentInSurvey`) holds the same rule as the save.
  test("Load Segment refuses another survey's private segment", async () => {
    await expect(loadNewSegmentInSurvey(ids.W, ids.segmentR, member())).rejects.toMatchObject({
      name: "InvalidInputError",
    });

    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
  });

  test("Load Segment deletes the old private segment only when no survey uses it", async () => {
    await loadNewSegmentInSurvey(ids.W, ids.shared, member());
    expect(await segmentIdOf(ids.W)).toBe(ids.shared);
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentW } })).toBeNull();

    // R's private segment, also used by W (only possible before this fix): R keeps it when W moves on.
    await prisma.survey.update({ where: { id: ids.W }, data: { segmentId: ids.segmentR } });
    await prisma.segment.update({ where: { id: ids.segmentR }, data: { title: ids.W } });
    await loadNewSegmentInSurvey(ids.W, ids.shared, member());

    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentR } })).not.toBeNull();
  });

  // ENG-7798: the route checks the caller's sight of the segment's filters before the write. A filter edit
  // landing after that check, here one that now reads R (Restricted, hidden from the member), is held off
  // by the attach's lock, or is seen by its re-check, so the attach never commits on filters it didn't check.
  test("Load Segment re-checks the segment's filters as a concurrent edit left them", async () => {
    const readsR = [
      {
        id: "clfilter00000000000007798",
        connector: null,
        resource: {
          id: "clresrc000000000000007798",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveCompleted" },
          value: { surveyScope: "specific", surveyIds: [ids.R], within: { amount: 30, unit: "days" } },
        },
      },
    ];

    let attach: Promise<TSurvey> | undefined;
    await prisma.$transaction(
      async (tx) => {
        // As a segment edit writes: its row `FOR UPDATE`, then the new filters.
        await tx.$queryRaw`SELECT 1 FROM "Segment" WHERE "id" = ${ids.shared} FOR UPDATE`;
        await tx.segment.update({ where: { id: ids.shared }, data: { filters: readsR as never } });
        attach = loadNewSegmentInSurvey(ids.W, ids.shared, member());
        // Caught here so the rejection isn't unhandled while the edit commits; asserted below.
        attach.catch(() => undefined);
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    await expect(attach).rejects.toMatchObject({ name: "InvalidInputError" });
    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentW } })).not.toBeNull();
  });

  test("Load Segment can re-load the survey's own private segment, which it keeps", async () => {
    await expect(loadNewSegmentInSurvey(ids.W, ids.segmentW, member())).resolves.toMatchObject({ id: ids.W });

    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentW } })).not.toBeNull();
  });

  test("a new survey can't be created on another survey's private segment", async () => {
    const create = async (segmentId: string) => {
      const stored = await prisma.segment.findUniqueOrThrow({
        where: { id: segmentId },
        select: {
          id: true,
          title: true,
          description: true,
          isPrivate: true,
          filters: true,
          workspaceId: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      return createSurvey(
        workspaceId,
        {
          name: "New link survey",
          type: "link",
          blocks: BLOCKS as never,
          segment: { ...stored, surveys: [] },
        },
        { creationFacts: { ownerId: null, visibility: "workspace" }, targetingActor: member() }
      );
    };

    await expect(create(ids.segmentR)).rejects.toMatchObject({ name: "InvalidInputError" });
    expect(await prisma.survey.count({ where: { name: "New link survey" } })).toBe(0);

    // A shared segment of the directory is still allowed.
    const created = await create(ids.shared);
    expect(await segmentIdOf(created.id)).toBe(ids.shared);
  });
});

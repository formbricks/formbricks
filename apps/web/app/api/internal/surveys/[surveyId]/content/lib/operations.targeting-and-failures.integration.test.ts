import {
  BLOCKS,
  afterCommit,
  checkoutId,
  editFile,
  entitlements,
  exportFile,
  fixture,
  headlineOf,
  preview,
  reworded,
  seedSurvey,
  storedSurvey,
  update,
} from "./__mocks__/operations-integration-setup";
import { createId } from "@paralleldrive/cuid2";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TBaseFilters } from "@formbricks/types/segment";
import { waitForBlockOn } from "@/integration/postgres-locks";

describe("the flow editor's start rules and typed Embedded Data (ENG-6930, ENG-6932)", () => {
  test("an Update writes the file's start rules and the calculated date field they set", async () => {
    const surveyId = await seedSurvey({ status: "draft" });
    const file = await exportFile(surveyId);
    const dateStorageKey = createId();
    const startRule = {
      id: createId(),
      conditions: { id: createId(), connector: "and", conditions: [] },
      actions: [
        {
          id: createId(),
          objective: "calculate",
          variableId: dateStorageKey,
          operator: "assign",
          value: { type: "expression", value: { type: "call", fn: "now", args: [] } },
        },
      ],
    };
    // Neither is in the legacy keys: a calculated date has no `variables` entry (json-shapes §6).
    file.survey.startLogic = [startRule];
    file.survey.embeddedFields = [
      ...(file.survey.embeddedFields as unknown[]),
      {
        storageKey: dateStorageKey,
        key: null,
        name: "signed_up_at",
        source: "computed",
        dataType: "date",
        defaultValue: null,
        locked: false,
      },
    ];

    const done = await preview(file);
    const response = await update(surveyId, done, { updatedAt: done.match!.exportedUpdatedAt });

    expect(response.status).toBe(200);
    const updated = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: {
        startLogic: true,
        embeddedDataLinks: {
          where: { storageKey: dateStorageKey },
          select: { embeddedData: { select: { source: true, dataType: true, surveyId: true } } },
        },
      },
    });
    expect(updated.startLogic).toEqual([startRule]);
    expect(updated.embeddedDataLinks).toEqual([
      { embeddedData: { source: "computed", dataType: "date", surveyId } },
    ]);
  });
});

describe("what an Update removes", () => {
  test("warns about each question and option it takes from a survey with responses, which a published one refuses", async () => {
    const surveyId = await seedSurvey({ status: "completed" });
    const file = await exportFile(surveyId);
    const fewer = editFile(file, (survey) => {
      const [block] = survey.blocks as { elements: { id: string; choices?: { id: string }[] }[] }[];
      block.elements = block.elements.filter((element) => element.id !== "feedback");
      block.elements[0].choices = block.elements[0].choices?.filter((option) => option.id !== "green");
    });

    expect((await preview(fewer)).match?.issues).toEqual([]);

    await prisma.response.create({ data: { surveyId, finished: true, data: { color: "Green" } } });
    const done = await preview(fewer);

    expect(done.match?.issues).toEqual([
      { code: "option_removed", severity: "warning", questionTag: "color", params: { option: "Green" } },
      {
        code: "question_removed",
        severity: "warning",
        questionTag: "feedback",
        params: { headline: "Anything else?" },
      },
    ]);
    // Published surveys lock what they launched with (ENG-6782): the Update is refused, nothing is written.
    const refused = await update(surveyId, done, { updatedAt: done.match!.updatedAt });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      code: "formbricks_file_invalid",
      invalid_params: [expect.objectContaining({ code: "immutable_option_deletion" })],
    });
    expect(await prisma.response.count({ where: { surveyId } })).toBe(1);
    expect((await storedSurvey(surveyId)).blocks).toEqual(BLOCKS);
  });

  test("a draft with responses takes the removals the report warns about", async () => {
    const surveyId = await seedSurvey({ status: "draft" });
    const file = await exportFile(surveyId);
    const fewer = editFile(file, (survey) => {
      const [block] = survey.blocks as { elements: { id: string; choices?: { id: string }[] }[] }[];
      block.elements = block.elements.filter((element) => element.id !== "feedback");
      block.elements[0].choices = block.elements[0].choices?.filter((option) => option.id !== "green");
    });

    await prisma.response.create({ data: { surveyId, finished: true, data: { color: "Green" } } });
    const done = await preview(fewer);

    expect(done.match?.issues?.map((issue) => issue.code)).toEqual(["option_removed", "question_removed"]);
    expect((await update(surveyId, done, { updatedAt: done.match!.updatedAt })).status).toBe(200);
    expect(await prisma.response.count({ where: { surveyId } })).toBe(1);
    // The removals the report warned about are what was stored.
    const after = await storedSurvey(surveyId);
    expect(headlineOf(after)).toBe("Which color?");
    const elements = (after.blocks as { elements: { id: string; choices?: { id: string }[] }[] }[])[0]
      .elements;
    expect(elements.map((element) => element.id)).not.toContain("feedback");
    expect(
      elements.find((element) => element.id === "color")?.choices?.map((choice) => choice.id)
    ).not.toContain("green");
  });

  test("removes the parts the workspace cannot hold with a warning, as a create does", async () => {
    entitlements.externalUrls = false;
    const surveyId = await seedSurvey({ status: "draft" });
    const file = await exportFile(surveyId);
    const endingId = (file.survey.endings as { id: string }[])[0].id;
    const withRedirect = editFile(file, (survey) => {
      survey.endings = [{ id: endingId, type: "redirectToUrl", url: "https://example.com", label: "Site" }];
    });

    const done = await preview(withRedirect);
    expect(done.report.issues).toContainEqual(
      expect.objectContaining({ code: "external_url_removed", severity: "warning" })
    );

    expect((await update(surveyId, done, { updatedAt: done.match!.updatedAt })).status).toBe(200);
    expect((await storedSurvey(surveyId)).endings).toEqual([
      expect.objectContaining({ id: endingId, type: "endScreen" }),
    ]);
  });
});

describe("an app survey targeted with a saved segment (ENG-7746)", () => {
  const TIER = "tier";
  const tierIs = (value: string): TBaseFilters => [
    {
      id: createId(),
      connector: null,
      resource: {
        id: createId(),
        root: { type: "attribute", contactAttributeKey: TIER },
        value,
        qualifier: { operator: "equals" },
      },
    },
  ];

  /** A paused app survey on a shared segment of the workspace's directory. */
  const seedOnSavedSegment = async () => {
    const surveyId = await seedSurvey({ status: "paused", type: "app", triggerIds: [checkoutId] });
    const { contactDirectoryId } = await prisma.workspace.findUniqueOrThrow({
      where: { id: fixture.workspaceId },
      select: { contactDirectoryId: true },
    });
    if (!contactDirectoryId) throw new Error("The fixture's workspace has no contact directory");
    await prisma.contactAttributeKey.upsert({
      where: { directoryId_key: { directoryId: contactDirectoryId, key: TIER } },
      create: { key: TIER, name: "Tier", workspaceId: fixture.workspaceId, directoryId: contactDirectoryId },
      update: {},
    });
    const segment = await prisma.segment.create({
      data: {
        title: `Customers ${createId()}`,
        isPrivate: false,
        filters: tierIs("vip@example.com"),
        workspaceId: fixture.workspaceId,
        directoryId: contactDirectoryId,
      },
      select: { id: true, title: true, filters: true },
    });
    await prisma.survey.update({ where: { id: surveyId }, data: { segmentId: segment.id } });
    return { surveyId, segment };
  };

  const segmentOf = (surveyId: string) =>
    prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: { segment: { select: { id: true, isPrivate: true, filters: true } } },
    });

  test("its exported file updates the content and keeps the survey on the saved segment", async () => {
    const { surveyId, segment } = await seedOnSavedSegment();
    const done = await preview(reworded(await exportFile(surveyId)));

    expect(done.match?.issues).toEqual([]);
    expect(done.match?.updateRefusal).toEqual([]);
    const response = await update(surveyId, done, { updatedAt: done.match!.exportedUpdatedAt });

    expect(response.status).toBe(200);
    expect(headlineOf(await storedSurvey(surveyId))).toBe("Which colour do you like?");
    expect((await segmentOf(surveyId)).segment).toEqual({
      id: segment.id,
      isPrivate: false,
      filters: segment.filters,
    });
  });

  test("a file with other filters moves it to its own segment, which the preview warns about first", async () => {
    const { surveyId, segment } = await seedOnSavedSegment();
    const edited = editFile(await exportFile(surveyId), (survey) => {
      survey.targeting = { filters: tierIs("someone-else@example.com") };
    });
    const done = await preview(edited);

    expect(done.match?.issues).toEqual([
      { code: "targeting_detached", severity: "warning", params: { segment: segment.title } },
    ]);
    expect((await update(surveyId, done, { updatedAt: done.match!.exportedUpdatedAt })).status).toBe(200);

    const after = (await segmentOf(surveyId)).segment;
    expect(after?.id).not.toBe(segment.id);
    expect(after?.isPrivate).toBe(true);
    expect(after?.filters).toMatchObject([{ resource: { value: "someone-else@example.com" } }]);
    // The saved segment itself is never edited.
    expect(
      await prisma.segment.findUniqueOrThrow({ where: { id: segment.id }, select: { filters: true } })
    ).toEqual({ filters: segment.filters });
  });

  test("an Update rewriting its own filters waits for a directory save without deadlocking it", async () => {
    // The survey on a private segment of its own, so the file's other filters rewrite that segment.
    const { surveyId, segment } = await seedOnSavedSegment();
    const own = await prisma.segment.create({
      data: {
        title: surveyId,
        isPrivate: true,
        filters: segment.filters,
        workspaceId: fixture.workspaceId,
      },
      select: { id: true },
    });
    await prisma.survey.update({ where: { id: surveyId }, data: { segmentId: own.id } });
    const done = await preview(
      editFile(await exportFile(surveyId), (survey) => {
        survey.targeting = { filters: tierIs("someone-else@example.com") };
      })
    );
    const { contactDirectoryId } = await prisma.workspace.findUniqueOrThrow({
      where: { id: fixture.workspaceId },
      select: { contactDirectoryId: true },
    });

    // A directory save (an unlink) locks the directory, then pauses its surveys. Taken while the Update
    // waits for the directory, the survey's row is free: the Update locks the directory before the survey.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pending: Promise<Response> | undefined;
    const save = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "ContactDirectory" WHERE "id" = ${contactDirectoryId} FOR UPDATE`;
        pending = update(surveyId, done, { updatedAt: done.match!.exportedUpdatedAt });
        await waitForBlockOn(tx);
        await tx.$queryRaw`SELECT 1 FROM "Survey" WHERE "id" = ${surveyId} FOR UPDATE`;
        release();
      },
      { timeout: 20_000, maxWait: 20_000 }
    );

    await expect(save).resolves.toBeUndefined();
    await held;
    expect((await pending!).status).toBe(200);
    expect((await segmentOf(surveyId)).segment?.filters).toMatchObject([
      { resource: { value: "someone-else@example.com" } },
    ]);
  }, 60_000);
});

describe("a failure in the work after an Update commits", () => {
  test("is answered as done, and the retry is refused as stale rather than writing twice", async () => {
    const surveyId = await seedSurvey({ status: "draft" });
    const before = await storedSurvey(surveyId);
    const done = await preview(reworded(await exportFile(surveyId)));
    const updatedAt = done.match!.exportedUpdatedAt;

    afterCommit.fail = true;
    const first = await update(surveyId, done, { updatedAt });

    // The update committed; only the reconciliation after it failed.
    expect(first.status).toBe(200);
    const after = await storedSurvey(surveyId);
    expect(headlineOf(after)).toBe("Which colour do you like?");
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());

    const retried = await update(surveyId, done, { updatedAt });
    expect(retried.status).toBe(409);
  });
});

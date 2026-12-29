import {
  type TFile,
  checkoutId,
  editFile,
  exportFile,
  fixture,
  headlineOf,
  preview,
  pricingId,
  reworded,
  seedSurvey,
  storedSurvey,
  update,
} from "./__mocks__/operations-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";

/** Change the survey the way the editor does, moving its `updatedAt` on. */
const editSurvey = (surveyId: string, data: { name?: string; status?: "inProgress" }) =>
  prisma.survey.update({ where: { id: surveyId }, data, select: { updatedAt: true } });

/** The exported file with its trigger pointed at another action the file carries. */
const withTrigger = (file: TFile, actionClassId: string, key: string): TFile => ({
  ...file,
  references: {
    ...(file.references as Record<string, unknown>),
    actionClasses: [
      { id: actionClassId, name: key, description: null, type: "code", key, noCodeConfig: null },
    ],
  },
  survey: {
    ...file.survey,
    distribution: {
      ...(file.survey.distribution as Record<string, unknown>),
      triggers: [{ actionClassId }],
    },
  },
});

describe("a file an Update would refuse", () => {
  test("is offered with the reasons in the preview, and the Update it describes is the 422 it predicts", async () => {
    const surveyId = await seedSurvey({ status: "paused" });
    // The first question's id changed, on a survey that is no longer a draft, and the type too.
    const file = editFile(await exportFile(surveyId), (survey) => {
      const blocks = survey.blocks as { elements: { id: string }[] }[];
      blocks[0].elements[0].id = "colour";
    });

    const done = await preview(file);

    expect(done.match).toMatchObject({ surveyId, triggers: "same" });
    expect(done.match?.updateRefusal).toEqual([
      expect.objectContaining({
        name: "survey.blocks.0.elements.0.id",
        code: "immutable_identifier",
        reason: expect.stringContaining("color"),
      }),
    ]);

    const response = await update(surveyId, done, { updatedAt: done.match!.exportedUpdatedAt });
    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params).toEqual(done.match?.updateRefusal);
  });

  test("names a file of another survey type", async () => {
    const surveyId = await seedSurvey({ status: "draft" });
    const file = editFile(await exportFile(surveyId), (survey) => {
      survey.type = "app";
    });

    const done = await preview(file);

    expect(done.match?.updateRefusal).toEqual([
      expect.objectContaining({ name: "survey.type", code: "read_only_field" }),
    ]);
  });
});

describe("a survey that changed after the export", () => {
  test("refuses the stale file with a 409 carrying the current updatedAt, and writes nothing", async () => {
    const surveyId = await seedSurvey({ status: "draft", type: "app", triggerIds: [checkoutId] });
    const file = await exportFile(surveyId);
    const { updatedAt } = await editSurvey(surveyId, { name: "Onboarding v2" });
    const actionClassesBefore = await prisma.actionClass.count({
      where: { workspaceId: fixture.workspaceId },
    });

    // The file brings a trigger the workspace lacks, which a commit would create.
    const done = await preview(withTrigger(reworded(file), "clnewaction0000000000001", "signup"));
    expect(done.match).toMatchObject({ updatedAt: updatedAt.toISOString(), triggers: "differ" });

    const response = await update(surveyId, done, { updatedAt: done.match!.exportedUpdatedAt });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "conflict",
      details: { currentUpdatedAt: updatedAt.toISOString() },
    });
    const after = await storedSurvey(surveyId);
    expect(headlineOf(after)).toBe("Which color?");
    expect(after.updatedAt).toEqual(updatedAt);
    expect(await prisma.actionClass.count({ where: { workspaceId: fixture.workspaceId } })).toBe(
      actionClassesBefore
    );
  });

  test("'Update anyway' writes against the updatedAt the review read, and is refused if it changed again", async () => {
    const surveyId = await seedSurvey({ status: "draft" });
    const file = await exportFile(surveyId);
    await editSurvey(surveyId, { name: "Onboarding v2" });
    const done = await preview(reworded(file));

    const anyway = await update(surveyId, done, { updatedAt: done.match!.updatedAt });

    expect(anyway.status).toBe(200);
    expect(headlineOf(await storedSurvey(surveyId))).toBe("Which colour do you like?");

    // The same review again: the survey moved on with the Update itself.
    const again = await update(
      surveyId,
      { ...done, payload: reworded(file, "Third wording").survey },
      {
        updatedAt: done.match!.updatedAt,
      }
    );
    expect(again.status).toBe(409);
    expect(headlineOf(await storedSurvey(surveyId))).toBe("Which colour do you like?");
  });
});

describe("an active survey", () => {
  test("is offered locked, and an Update of it is refused with a 422 and writes nothing", async () => {
    const surveyId = await seedSurvey({ status: "inProgress" });
    const file = await exportFile(surveyId);

    const done = await preview(reworded(file));
    expect(done.match).toMatchObject({ surveyId, status: "inProgress" });

    const response = await update(surveyId, done, { updatedAt: done.match!.exportedUpdatedAt });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "survey_active" });
    expect(headlineOf(await storedSurvey(surveyId))).toBe("Which color?");
  });

  test("is refused when it goes live after the review, with 'Update anyway' too", async () => {
    const surveyId = await seedSurvey({ status: "paused" });
    const done = await preview(reworded(await exportFile(surveyId)));
    await editSurvey(surveyId, { status: "inProgress" });

    const response = await update(surveyId, done, { updatedAt: done.match!.updatedAt });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "survey_active" });
    expect(headlineOf(await storedSurvey(surveyId))).toBe("Which color?");
  });

  test("is refused when it goes live while the Update waits for it, rather than overwritten", async () => {
    const surveyId = await seedSurvey({ status: "paused" });
    const done = await preview(reworded(await exportFile(surveyId)));

    // Another writer takes the survey live and holds its row until the Update is waiting for it.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let activated: () => void = () => undefined;
    const isActivated = new Promise<void>((resolve) => {
      activated = resolve;
    });
    const activation = prisma.$transaction(async (tx) => {
      await tx.survey.update({ where: { id: surveyId }, data: { status: "inProgress" } });
      activated();
      await held;
    });
    await isActivated;

    const pending = update(surveyId, done, { updatedAt: done.match!.updatedAt });
    // Long enough for the Update to read, check and reach the survey's row.
    await new Promise((resolve) => setTimeout(resolve, 500));
    release();
    await activation;
    const response = await pending;

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "survey_active" });
    const after = await storedSurvey(surveyId);
    expect(after.status).toBe("inProgress");
    expect(headlineOf(after)).toBe("Which color?");
  });
});

describe("triggers", () => {
  test("the same triggers offer no choice; different ones are replaced, or kept with 'Keep current'", async () => {
    const surveyId = await seedSurvey({ status: "paused", type: "app", triggerIds: [checkoutId] });
    const file = await exportFile(surveyId);

    expect((await preview(file)).match?.triggers).toBe("same");

    // The file's trigger is the workspace's "pricing" action, matched by key.
    const done = await preview(withTrigger(file, "clfileaction000000000001", "pricing"));
    expect(done.match?.triggers).toBe("differ");

    const kept = await update(surveyId, done, { updatedAt: done.match!.updatedAt, triggers: "keep" });
    expect(kept.status).toBe(200);
    const afterKeep = await storedSurvey(surveyId);
    expect(afterKeep.triggers).toEqual([{ actionClassId: checkoutId }]);

    const used = await update(surveyId, done, {
      updatedAt: afterKeep.updatedAt.toISOString(),
      triggers: "file",
    });
    expect(used.status).toBe(200);
    expect((await storedSurvey(surveyId)).triggers).toEqual([{ actionClassId: pricingId }]);
  });

  test("'Use the file's' takes only the file's triggers, and keeps the survey's display settings", async () => {
    const surveyId = await seedSurvey({ status: "paused", type: "app", triggerIds: [checkoutId] });
    const displaySettings = {
      displayOption: "displayOnce",
      displayIntervalDays: 30,
      displayPercentage: 50,
      recontactDays: 14,
      autoClose: 30,
      autoComplete: 100,
      delay: 5,
    } as const;
    await prisma.survey.update({ where: { id: surveyId }, data: displaySettings });
    const file = withTrigger(await exportFile(surveyId), "clfileaction000000000002", "pricing");
    // The file's own display settings differ from the survey's.
    file.survey.distribution = {
      ...(file.survey.distribution as Record<string, unknown>),
      displayOption: "displayMultiple",
      displayIntervalDays: null,
      displayPercentage: null,
      recontactDays: null,
      autoClose: null,
      autoComplete: null,
      delay: 0,
    };

    const done = await preview(file);
    expect(done.match?.triggers).toBe("differ");
    const response = await update(surveyId, done, { updatedAt: done.match!.updatedAt, triggers: "file" });

    expect(response.status).toBe(200);
    const after = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: {
        displayOption: true,
        displayIntervalDays: true,
        displayPercentage: true,
        recontactDays: true,
        autoClose: true,
        autoComplete: true,
        delay: true,
        triggers: { select: { actionClassId: true } },
      },
    });
    // A decimal column, read back as a Decimal.
    expect({ ...after, displayPercentage: Number(after.displayPercentage) }).toEqual({
      ...displaySettings,
      triggers: [{ actionClassId: pricingId }],
    });
  });

  test("'Keep current' creates none of the actions the file's triggers would need", async () => {
    const surveyId = await seedSurvey({ status: "paused", type: "app", triggerIds: [checkoutId] });
    const done = await preview(
      withTrigger(await exportFile(surveyId), "clnewaction0000000000002", "upgrade")
    );
    expect(done.match?.triggers).toBe("differ");

    const kept = await update(surveyId, done, { updatedAt: done.match!.updatedAt, triggers: "keep" });

    expect(kept.status).toBe(200);
    expect(
      await prisma.actionClass.count({ where: { workspaceId: fixture.workspaceId, key: "upgrade" } })
    ).toBe(0);
    expect((await storedSurvey(surveyId)).triggers).toEqual([{ actionClassId: checkoutId }]);
  });

  test("are locked to the current ones when the file's would leave a live app survey with nothing to show it", async () => {
    const surveyId = await seedSurvey({ status: "paused", type: "app", triggerIds: [checkoutId] });
    const file = await exportFile(surveyId);
    const withoutTriggers: TFile = {
      ...file,
      survey: {
        ...file.survey,
        distribution: { ...(file.survey.distribution as Record<string, unknown>), triggers: [] },
      },
    };

    const done = await preview(withoutTriggers);
    expect(done.match?.triggers).toBe("keep_only");

    // The server holds the same rule, whatever the client sends.
    const refused = await update(surveyId, done, { updatedAt: done.match!.updatedAt, triggers: "file" });
    expect(refused.status).toBe(422);
    expect((await storedSurvey(surveyId)).triggers).toEqual([{ actionClassId: checkoutId }]);
  });
});

describe("shared hidden fields and variables", () => {
  test("a shared field the file brings is linked to the workspace's library, as a create links it", async () => {
    const surveyId = await seedSurvey({ status: "draft" });
    const library = await prisma.embeddedData.create({
      data: {
        key: "plan_tier",
        name: "Plan tier",
        source: "ingested",
        dataType: "string",
        workspaceId: fixture.workspaceId,
      },
      select: { id: true },
    });
    const file = await exportFile(surveyId);
    file.survey.hiddenFields = { enabled: true, fieldIds: ["plan_tier", "channel"] };
    // The file's typed Embedded Data (ENG-6930) is what the Update writes; the legacy keys have to agree.
    const hiddenField = (storageKey: string, key: string | null) => ({
      storageKey,
      key,
      name: storageKey,
      source: "ingested",
      dataType: "string",
      defaultValue: null,
      locked: false,
    });
    file.survey.embeddedFields = [
      ...(file.survey.embeddedFields as { source: string }[]).filter((entry) => entry.source === "computed"),
      hiddenField("plan_tier", "plan_tier"),
      hiddenField("channel", null),
    ];
    file.references = {
      ...(file.references as Record<string, unknown>),
      embeddedFields: [
        {
          storageKey: "plan_tier",
          key: "plan_tier",
          name: "Plan tier",
          source: "ingested",
          dataType: "string",
          defaultValue: null,
          locked: false,
        },
      ],
    };

    const done = await preview(file);
    const response = await update(surveyId, done, { updatedAt: done.match!.exportedUpdatedAt });

    expect(response.status).toBe(200);
    const links = await prisma.surveyEmbeddedData.findMany({
      where: { surveyId },
      select: { storageKey: true, embeddedData: { select: { id: true, surveyId: true } } },
    });
    const byStorageKey = Object.fromEntries(
      links.map(({ storageKey, embeddedData }) => [storageKey, embeddedData])
    );
    // The library's own row, not a copy local to the survey; a field the library lacks stays local.
    expect(byStorageKey.plan_tier).toEqual({ id: library.id, surveyId: null });
    expect(byStorageKey.channel).toEqual({ id: expect.any(String), surveyId });
    expect(
      await prisma.embeddedData.count({ where: { workspaceId: fixture.workspaceId, key: "plan_tier" } })
    ).toBe(1);
  });
});

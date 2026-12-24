import { assert, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { flushAfter } from "@/integration/after";
import { resetDb } from "@/integration/reset-db";
import { reconcileFeedbackSourcesForSurvey } from "@/lib/feedback-source/mapping-reconciliation";
import { resolveFormbricksMappingsInput } from "@/lib/feedback-source/mappings";
import { handleFeedbackSourcePipeline } from "@/lib/feedback-source/pipeline-handler";
import {
  createFeedbackSourceWithMappings,
  updateFeedbackSourceWithMappings,
} from "@/lib/feedback-source/service";
import { getResponse } from "@/lib/response/service";
import { getSurvey, selectSurvey } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";
import { updateSurveyDraft } from "@/modules/survey/editor/lib/survey";

// Next holds `after()` work until the response is sent; the harness stand-in queues it until
// `flushAfter()`, so the save below takes the same deferred path a real request does.
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal())
);

/**
 * ENG-2064 against real Postgres: a survey save reconciles the feedback sources that map it.
 *
 * A feedback source stores one mapping row per survey question it publishes to Hub, and the publish
 * path iterates those rows rather than the survey. So when a survey is edited, any drift between the
 * rows and the questions is silent data loss or silently wrong-typed data. The diff itself is unit
 * tested (`lib/feedback-source/mapping-reconciliation.test.ts`); this proves the editor's draft save
 * reaches it and that the rows it writes are the right ones, scoped to the saved survey.
 *
 * The seeded rows already describe a survey that has drifted, so one ordinary save with no question
 * edits is the whole trigger.
 */

const OPEN_TEXT = "q-open-text";
const NPS = "q-nps";
/** contactInfo has no Hub field, so no source may ever map it. */
const CONTACT_INFO = "q-contact-info";
const STALE = "el-deleted-from-the-survey";
const SIBLING_ELEMENT = "el-belongs-to-the-sibling-survey";

const BLOCKS = [
  {
    id: "clbk1234567890123456782064",
    name: "Main Block",
    elements: [
      {
        id: OPEN_TEXT,
        type: "openText",
        headline: { default: "What should we improve?" },
        required: false,
        inputType: "text",
        charLimit: { enabled: false },
      },
      {
        id: NPS,
        type: "nps",
        headline: { default: "How likely are you to recommend us?" },
        required: false,
        lowerLabel: { default: "Not likely" },
        upperLabel: { default: "Very likely" },
      },
      {
        id: CONTACT_INFO,
        type: "contactInfo",
        headline: { default: "How can we reach you?" },
        required: false,
        firstName: { show: true, required: false, placeholder: { default: "First name" } },
        lastName: { show: false, required: false, placeholder: { default: "Last name" } },
        email: { show: true, required: false, placeholder: { default: "Email" } },
        phone: { show: false, required: false, placeholder: { default: "Phone" } },
        company: { show: false, required: false, placeholder: { default: "Company" } },
      },
    ],
  },
];

const ids = {
  organization: "",
  workspace: "",
  survey: "",
  sibling: "",
  directory: "",
  trackAll: "",
  curatedHeldBack: "",
  curatedRetyped: "",
};

type TMapping = { surveyId: string; elementId: string; hubFieldType: "text" | "rating" | "nps" };

const seedSource = async (
  name: string,
  elementScope: "all" | "specific",
  mappings: TMapping[]
): Promise<string> => {
  const source = await prisma.feedbackSource.create({
    data: {
      name,
      type: "formbricks_survey",
      status: "active",
      elementScope,
      workspaceId: ids.workspace,
      feedbackDirectoryId: ids.directory,
    },
    select: { id: true },
  });
  await prisma.feedbackSourceFormbricksMapping.createMany({
    data: mappings.map((mapping) => ({
      ...mapping,
      feedbackSourceId: source.id,
      workspaceId: ids.workspace,
    })),
  });
  return source.id;
};

const seedSurveys = async (): Promise<void> => {
  const organization = await prisma.organization.create({ data: { name: "ENG-2064 Org" } });
  const workspace = await prisma.workspace.create({
    data: { name: "ENG-2064 Workspace", organizationId: organization.id },
  });
  ids.workspace = workspace.id;
  ids.organization = organization.id;

  ids.survey = (
    await prisma.survey.create({
      data: {
        name: "Mapped",
        type: "link",
        status: "draft",
        workspaceId: workspace.id,
        blocks: BLOCKS as never,
      },
      select: { id: true },
    })
  ).id;
  // A second survey, mapped by the same source, that the test never saves.
  ids.sibling = (
    await prisma.survey.create({
      data: {
        name: "Sibling",
        blocks: BLOCKS as never,
        type: "link",
        status: "draft",
        workspaceId: workspace.id,
      },
      select: { id: true },
    })
  ).id;

  const directory = await prisma.feedbackDirectory.create({
    data: { name: "ENG-2064 Directory", organizationId: organization.id },
  });
  ids.directory = directory.id;
  // The source carries a composite FK onto this assignment row, so it must exist first.
  await prisma.feedbackDirectoryWorkspace.create({
    data: { feedbackDirectoryId: directory.id, workspaceId: workspace.id },
  });
};

const seedSources = async () => {
  // Tracks everything: must drop the stale row AND pick up every supported question, while the row it
  // holds for the sibling survey stays untouched.
  ids.trackAll = await seedSource("all", "all", [
    { surveyId: ids.survey, elementId: STALE, hubFieldType: "text" },
    { surveyId: ids.sibling, elementId: SIBLING_ELEMENT, hubFieldType: "nps" },
  ]);

  // Curated subset whose only row for this survey is stale: the "never leave a survey with zero
  // mappings" guard keeps that row rather than orphan the source.
  ids.curatedHeldBack = await seedSource("specific held back", "specific", [
    { surveyId: ids.survey, elementId: STALE, hubFieldType: "text" },
  ]);

  // Curated subset with two rows, so the hold-back does not apply: the stale one is deleted and the
  // real one retyped, and the source still adopts none of the questions it was never mapped to. It is
  // a separate source from the held-back one, because a second row there would lift the hold-back.
  ids.curatedRetyped = await seedSource("specific retyped", "specific", [
    { surveyId: ids.survey, elementId: STALE, hubFieldType: "text" },
    { surveyId: ids.survey, elementId: OPEN_TEXT, hubFieldType: "nps" },
  ]);
};

const mappings = (feedbackSourceId: string, surveyId: string) =>
  prisma.feedbackSourceFormbricksMapping.findMany({
    where: { feedbackSourceId, surveyId },
    select: { elementId: true, hubFieldType: true },
    orderBy: { elementId: "asc" },
  });

const elementIds = async (feedbackSourceId: string, surveyId: string): Promise<string[]> =>
  (await mappings(feedbackSourceId, surveyId)).map((row) => row.elementId);

/** The editor's "Save as draft": the stored survey, saved back unchanged. */
const saveDraft = async (): Promise<void> => {
  const survey = await prisma.survey
    .findUniqueOrThrow({ where: { id: ids.survey }, select: selectSurvey })
    .then((row) => transformPrismaSurvey(row));
  await updateSurveyDraft(survey);
};

describe("a survey save reconciles its feedback sources (ENG-2064)", () => {
  beforeEach(async () => {
    await resetDb();
    await seedSurveys();
    await seedSources();
  });

  test("honouring elementScope, the zero-mapping hold-back and sibling surveys", async () => {
    await saveDraft();

    // Deferred until the response is sent, like Next does: nothing has moved yet.
    expect(await elementIds(ids.trackAll, ids.survey)).toEqual([STALE]);

    await flushAfter();

    // `all`: the stale row is gone and every supported question is mapped, with its own Hub type;
    // contactInfo has no Hub field and is never adopted.
    expect(await mappings(ids.trackAll, ids.survey)).toEqual([
      { elementId: NPS, hubFieldType: "nps" },
      { elementId: OPEN_TEXT, hubFieldType: "text" },
    ]);
    // Saving one survey leaves another survey's rows on the same source alone.
    expect(await elementIds(ids.trackAll, ids.sibling)).toEqual([SIBLING_ELEMENT]);

    // `specific`, reconciled: the stale row deleted, the curated one retyped to exactly the type
    // openText maps to, and nothing adopted.
    expect(await mappings(ids.curatedRetyped, ids.survey)).toEqual([
      { elementId: OPEN_TEXT, hubFieldType: "text" },
    ]);

    // `specific`, held back: its single stale row stays, so the source can still be found for this survey.
    expect(await elementIds(ids.curatedHeldBack, ids.survey)).toEqual([STALE]);
    const statuses = await prisma.feedbackSource.findMany({
      where: { id: { in: [ids.trackAll, ids.curatedHeldBack, ids.curatedRetyped] } },
      select: { status: true },
    });
    expect(statuses.map((source) => source.status)).toEqual(["active", "active", "active"]);
  });
});

const { publish } = vi.hoisted(() => ({ publish: vi.fn() }));
vi.mock("@/modules/hub", () => ({ createFeedbackRecordsBatch: publish }));

describe("editing one survey of a feedback source", () => {
  beforeEach(async () => {
    await resetDb();
    await seedSurveys();
    publish.mockReset().mockResolvedValue({ results: [{}] });
  });

  const all = [OPEN_TEXT, NPS];
  const specific = [OPEN_TEXT];
  const added = "q-new";
  const tracked = [added, NPS, OPEN_TEXT];

  test("treats a real survey from another workspace as missing", async () => {
    const other = await prisma.workspace.create({
      data: { name: "Other", organizationId: ids.organization },
    });
    await expect(
      resolveFormbricksMappingsInput([{ surveyId: ids.survey, elementIds: all }], other.id)
    ).rejects.toThrow(ResourceNotFoundError);
  });

  test("rechecks visibility when creating a source after survey selection", async () => {
    const selection = await resolveFormbricksMappingsInput(
      [{ surveyId: ids.survey, elementIds: all }],
      ids.workspace
    );
    await prisma.survey.update({ where: { id: ids.survey }, data: { visibility: "restricted" } });
    await expect(
      createFeedbackSourceWithMappings(
        ids.workspace,
        { name: "Restricted", type: "formbricks_survey", feedbackDirectoryId: ids.directory },
        selection
      )
    ).rejects.toThrow(OperationNotAllowedError);
  });

  test("allows an edit to a survey restricted after attachment", async () => {
    const sourceId = await seedSource("Existing", "all", [
      { surveyId: ids.survey, elementId: OPEN_TEXT, hubFieldType: "text" },
    ]);
    await prisma.survey.update({ where: { id: ids.survey }, data: { visibility: "restricted" } });
    const selection = await resolveFormbricksMappingsInput(
      [{ surveyId: ids.survey, elementIds: [NPS] }],
      ids.workspace,
      [ids.survey]
    );
    await updateFeedbackSourceWithMappings(sourceId, ids.workspace, {}, selection);
    expect(await elementIds(sourceId, ids.survey)).toEqual([NPS]);
  });

  test("refuses to attach a sibling that became restricted after selection", async () => {
    const sourceId = await seedSource("Unchanged", "all", [
      { surveyId: ids.survey, elementId: OPEN_TEXT, hubFieldType: "text" },
    ]);
    const selection = await resolveFormbricksMappingsInput(
      [{ surveyId: ids.sibling, elementIds: all }],
      ids.workspace
    );
    await prisma.survey.update({ where: { id: ids.sibling }, data: { visibility: "restricted" } });
    await expect(updateFeedbackSourceWithMappings(sourceId, ids.workspace, {}, selection)).rejects.toThrow(
      OperationNotAllowedError
    );
    expect(await elementIds(sourceId, ids.sibling)).toEqual([]);
  });

  test("saving all leaves a mapped sibling tracking all even with an unmapped curated survey", async () => {
    const sourceId = await seedSource(
      "Legacy",
      "all",
      [ids.survey, ids.sibling].map((surveyId) => ({
        surveyId,
        elementId: OPEN_TEXT,
        hubFieldType: "text",
      }))
    );
    const third = await prisma.survey.create({
      data: { name: "No eligible questions", type: "link", workspaceId: ids.workspace },
    });
    await prisma.feedbackSourceSurveyScope.create({
      data: {
        feedbackSourceId: sourceId,
        workspaceId: ids.workspace,
        surveyId: third.id,
        elementScope: "specific",
      },
    });
    await updateFeedbackSourceWithMappings(
      sourceId,
      ids.workspace,
      {},
      await resolveFormbricksMappingsInput([{ surveyId: ids.survey, elementIds: all }], ids.workspace)
    );
    const sibling = await getSurvey(ids.sibling);
    assert(sibling);
    await reconcileFeedbackSourcesForSurvey(ids.sibling, sibling.blocks);
    expect(await elementIds(sourceId, ids.sibling)).toEqual([NPS, OPEN_TEXT]);
  });

  test("repairing an empty source with another survey keeps the replaced survey disconnected", async () => {
    const sourceId = await seedSource("Replace", "all", [
      { surveyId: ids.survey, elementId: OPEN_TEXT, hubFieldType: "text" },
    ]);
    const survey = await getSurvey(ids.survey);
    assert(survey);
    const [block] = survey.blocks;
    const upload = {
      id: OPEN_TEXT,
      type: TSurveyElementTypeEnum.FileUpload as const,
      headline: { default: "Upload a file" },
      required: false,
      allowMultipleFiles: false,
    };
    await reconcileFeedbackSourcesForSurvey(ids.survey, [{ ...block, elements: [upload] }]);
    expect(await elementIds(sourceId, ids.survey)).toEqual([]);

    const replacement = await resolveFormbricksMappingsInput(
      [{ surveyId: ids.sibling, elementIds: all }],
      ids.workspace
    );
    const repaired = await updateFeedbackSourceWithMappings(sourceId, ids.workspace, {}, replacement);
    expect(repaired.status).toBe("active");

    await reconcileFeedbackSourcesForSurvey(ids.survey, survey.blocks);
    expect(await elementIds(sourceId, ids.survey)).toEqual([]);
    expect(await elementIds(sourceId, ids.sibling)).toEqual([NPS, OPEN_TEXT]);
  });

  test("a survey tracking all regains eligible questions after losing its last mapping", async () => {
    const sourceId = await seedSource("Retyped", "all", [
      { surveyId: ids.survey, elementId: OPEN_TEXT, hubFieldType: "text" },
      { surveyId: ids.sibling, elementId: OPEN_TEXT, hubFieldType: "text" },
    ]);
    const sibling = await getSurvey(ids.sibling);
    assert(sibling);
    const [block] = sibling.blocks;
    await reconcileFeedbackSourcesForSurvey(ids.sibling, [
      { ...block, elements: [{ ...block.elements[2], id: OPEN_TEXT }] },
    ]);
    expect(await elementIds(sourceId, ids.sibling)).toEqual([]);

    // Editing the only remaining mapped survey must not count as replacing an empty source.
    await updateFeedbackSourceWithMappings(
      sourceId,
      ids.workspace,
      {},
      await resolveFormbricksMappingsInput([{ surveyId: ids.survey, elementIds: all }], ids.workspace)
    );
    await reconcileFeedbackSourcesForSurvey(ids.sibling, sibling.blocks);
    expect(await elementIds(sourceId, ids.sibling)).toEqual([NPS, OPEN_TEXT]);
  });

  test.each([
    {
      edit: "all",
      initial: specific,
      selected: all,
      sibling: specific,
      expectedEdited: tracked,
      expectedSibling: specific,
    },
    {
      edit: "specific",
      initial: all,
      selected: specific,
      sibling: all,
      expectedEdited: specific,
      expectedSibling: tracked,
    },
    {
      edit: "specific on a mixed source",
      initial: specific,
      selected: specific,
      sibling: all,
      expectedEdited: specific,
      expectedSibling: tracked,
    },
  ])(
    "saving $edit preserves the sibling selection and its answers",
    async ({ initial, selected, sibling, expectedEdited, expectedSibling }) => {
      const source = await createFeedbackSourceWithMappings(
        ids.workspace,
        { name: "Product feedback", type: "formbricks_survey", feedbackDirectoryId: ids.directory },
        await resolveFormbricksMappingsInput(
          [
            { surveyId: ids.survey, elementIds: initial },
            { surveyId: ids.sibling, elementIds: sibling },
          ],
          ids.workspace
        )
      );
      const original = source.formbricksMappings.filter((m) => m.surveyId === ids.sibling);
      const updated = await updateFeedbackSourceWithMappings(
        source.id,
        ids.workspace,
        {},
        await resolveFormbricksMappingsInput([{ surveyId: ids.survey, elementIds: selected }], ids.workspace)
      );
      // At least one of the two surveys remains curated, even when the edit selects all.
      expect(updated.elementScope).toBe("specific");
      const preserved = updated.formbricksMappings.filter((m) => m.surveyId === ids.sibling);
      expect(preserved).toHaveLength(sibling.length);
      expect(preserved).toEqual(expect.arrayContaining(original));

      for (const surveyId of [ids.survey, ids.sibling]) {
        const survey = await getSurvey(surveyId);
        assert(survey);
        const [block] = survey.blocks;
        const blocks = [{ ...block, elements: [...block.elements, { ...block.elements[0], id: added }] }];
        await prisma.survey.update({ where: { id: surveyId }, data: { blocks } });
        await reconcileFeedbackSourcesForSurvey(surveyId, blocks);
      }
      expect(await elementIds(source.id, ids.survey)).toEqual(expectedEdited);
      expect(await elementIds(source.id, ids.sibling)).toEqual(expectedSibling);

      const { id } = await prisma.response.create({
        data: { surveyId: ids.sibling, finished: true, data: { [OPEN_TEXT]: "Still connected" } },
      });
      const response = await getResponse(id);
      const survey = await getSurvey(ids.sibling);
      assert(response && survey);
      await handleFeedbackSourcePipeline(response, survey, ids.workspace);
      expect(publish).toHaveBeenCalledWith([
        expect.objectContaining({
          tenant_id: ids.directory,
          field_id: OPEN_TEXT,
          value_text: "Still connected",
        }),
      ]);
    }
  );
});

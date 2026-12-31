import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TResponseData } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { getSurveyForV3Write, updateScopedResponse } from "@/app/api/v3/responses/lib/write-service";
import { resetDb } from "@/integration/reset-db";
import { handleFeedbackSourcePipeline } from "@/lib/feedback-source/pipeline-handler";
import { getResponseSnapshotForPipeline } from "@/lib/response/service";
import { getSurvey } from "@/lib/survey/service";
import type { FeedbackRecordCreateParams } from "@/modules/hub";
import {
  createFeedbackRecordsBatch,
  deleteFeedbackRecord,
  listFeedbackRecords,
  updateFeedbackRecord,
} from "@/modules/hub/service";
import { drainDeletionCleanups } from "./drain";

/**
 * A correction to a finished response (`PATCH /api/v3/responses/{responseId}`) and the Hub, against a real
 * Postgres: the v3 write, the cleanup row it commits and the drain. The Hub is an in-memory stand-in at
 * `modules/hub/service.ts` that keeps the two rules the drain relies on: one record per submission and
 * field, a second create for it a 409, and an update by record id. It does not prove the real Hub.
 */

vi.mock("@/app/lib/pipelines", () => ({ sendToPipeline: vi.fn() }));
vi.mock("@/modules/hub/service", () => ({
  createFeedbackRecordsBatch: vi.fn(),
  deleteFeedbackRecord: vi.fn(),
  listFeedbackRecords: vi.fn(),
  updateFeedbackRecord: vi.fn(),
}));

type THubRecord = FeedbackRecordCreateParams & { id: string };

const hubOk = (data: unknown) => ({ data, error: null }) as never;
const hubError = (status: number) =>
  ({ data: null, error: { status, message: `hub ${status}`, detail: "" } }) as never;

const hub = new Map<string, THubRecord>();
let hubDown = false;

const installHub = () => {
  hub.clear();
  hubDown = false;
  vi.mocked(createFeedbackRecordsBatch).mockImplementation((inputs) =>
    Promise.resolve({
      results: inputs.map((input) => {
        const id = `${input.submission_id}:${input.field_id}`;
        if (hubDown) return hubError(503);
        if (hub.has(id)) return hubError(409);
        hub.set(id, { ...input, id });
        return hubOk({ id });
      }),
    })
  );
  vi.mocked(listFeedbackRecords).mockImplementation((params) =>
    Promise.resolve(
      hubDown
        ? hubError(503)
        : hubOk({
            data: [...hub.values()].filter(
              (record) =>
                record.tenant_id === params.tenant_id &&
                (!params.submission_id || params.submission_id.includes(record.submission_id)) &&
                (!params.field_id || params.field_id.includes(record.field_id))
            ),
          })
    )
  );
  vi.mocked(updateFeedbackRecord).mockImplementation((id, params) => {
    hub.set(id, { ...hub.get(id)!, ...(params as Partial<THubRecord>) });
    return Promise.resolve(hubOk({ id }));
  });
  vi.mocked(deleteFeedbackRecord).mockImplementation((id) => {
    hub.delete(id);
    return Promise.resolve(hubOk({ deleted: true }));
  });
};

const ORIGINAL: TResponseData = { "el-text": "Orignal", "el-multi": ["Surveys", "Analytics"], "el-nps": 3 };

describe("a corrected response and the Hub (real Postgres, in-memory Hub)", () => {
  let workspaceId: string;
  let surveyId: string;
  let responseId: string;

  /** The response's records in the Hub, as field id to value. */
  const hubValues = () =>
    Object.fromEntries(
      [...hub.values()].map((record) => [record.field_id, record.value_text ?? record.value_number])
    );

  const patchResponse = async (patch: Parameters<typeof updateScopedResponse>[0]["patch"]) => {
    const survey = (await getSurveyForV3Write(surveyId))!;
    return updateScopedResponse({ responseId, workspaceId, survey, patch });
  };
  const patchData = (data: TResponseData) => patchResponse({ data });

  beforeEach(async () => {
    vi.clearAllMocks();
    installHub();
    await resetDb();

    const organizationId = (await prisma.organization.create({ data: { name: "Acme" } })).id;
    workspaceId = (await prisma.workspace.create({ data: { name: "Europe", organizationId } })).id;
    const feedbackDirectoryId = (
      await prisma.feedbackDirectory.create({ data: { name: "Main", organizationId } })
    ).id;
    await prisma.feedbackDirectoryWorkspace.create({ data: { feedbackDirectoryId, workspaceId } });
    surveyId = (
      await prisma.survey.create({
        data: {
          name: "Product feedback",
          workspaceId,
          type: "link",
          status: "inProgress",
          blocks: [
            {
              id: "block-1",
              name: "Block 1",
              elements: [
                {
                  id: "el-text",
                  type: TSurveyElementTypeEnum.OpenText,
                  headline: { default: "How can we improve?" },
                  required: false,
                  inputType: "text",
                  charLimit: { enabled: false },
                },
                {
                  id: "el-multi",
                  type: TSurveyElementTypeEnum.MultipleChoiceMulti,
                  headline: { default: "Which features do you use?" },
                  required: false,
                  choices: [
                    { id: "surveys", label: { default: "Surveys" } },
                    { id: "analytics", label: { default: "Analytics" } },
                    { id: "integrations", label: { default: "Integrations" } },
                  ],
                },
                {
                  id: "el-nps",
                  type: TSurveyElementTypeEnum.NPS,
                  headline: { default: "How likely to recommend?" },
                  required: false,
                  isColorCodingEnabled: false,
                },
              ],
            },
          ],
        },
      })
    ).id;
    const source = await prisma.feedbackSource.create({
      data: { name: "Hub source", type: "formbricks_survey", workspaceId, feedbackDirectoryId },
    });
    const mapping = { feedbackSourceId: source.id, workspaceId, surveyId };
    await prisma.feedbackSourceFormbricksMapping.createMany({
      data: [
        { ...mapping, elementId: "el-text", hubFieldType: "text" },
        { ...mapping, elementId: "el-multi", hubFieldType: "categorical" },
        { ...mapping, elementId: "el-nps", hubFieldType: "nps" },
      ],
    });

    // With the option ids a survey stores beside the answers, which win over the answers' text.
    responseId = (
      await prisma.response.create({
        data: {
          surveyId,
          finished: true,
          data: ORIGINAL,
          meta: { choiceIds: { "el-multi": ["surveys", "analytics"] } },
        },
      })
    ).id;
    // What `responseFinished` did when the response came in.
    const response = (await getResponseSnapshotForPipeline(responseId))!;
    await handleFeedbackSourcePipeline(response, (await getSurvey(surveyId))!, workspaceId);
  });

  test("the records follow: changed answers are updated, new ones added, removed ones deleted", async () => {
    expect(hubValues()).toEqual({
      "el-text": "Orignal",
      "el-multi__surveys": "Surveys",
      "el-multi__analytics": "Analytics",
      "el-nps": 3,
    });

    await patchData({ "el-text": "Original", "el-multi": ["Analytics", "Integrations"] });

    expect(hubValues()).toEqual({
      "el-text": "Original",
      "el-multi__analytics": "Analytics",
      "el-multi__integrations": "Integrations",
    });
    expect(await prisma.deletionCleanup.count()).toBe(0);
  });

  test("an answer corrected while the response was reopened follows once it is finished again", async () => {
    await patchResponse({ finished: false, data: { "el-text": "Original" } });
    expect(hubValues()).toMatchObject({ "el-text": "Orignal", "el-nps": 3 });

    await patchResponse({ finished: true });

    expect(hubValues()).toEqual({ "el-text": "Original" });
  });

  // The later correction deletes the older drain's row and finishes first; the older drain then overwrites it
  // and fails, so only the row it puts back can repair the Hub.
  test("an older drain that fails after overwriting a later correction leaves a row that repairs it", async () => {
    const update = vi.mocked(updateFeedbackRecord).getMockImplementation()!;
    vi.mocked(updateFeedbackRecord).mockImplementation(async (id, params) => {
      if (params.value_text !== "First") return update(id, params);
      await patchData({ ...ORIGINAL, "el-text": "Second" });
      hubDown = true;
      return update(id, params);
    });

    await patchData({ ...ORIGINAL, "el-text": "First" });

    expect(hubValues()["el-text"]).toBe("First");
    const rows = await prisma.deletionCleanup.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "hubResponseOutcome", responseIds: [responseId] });

    hubDown = false;
    await prisma.deletionCleanup.updateMany({ data: { nextAttemptAt: new Date() } });
    await drainDeletionCleanups();

    expect(hubValues()["el-text"]).toBe("Second");
    expect(await prisma.deletionCleanup.count()).toBe(0);
  });

  test("a Hub outage does not fail the correction; the drain job delivers the latest one", async () => {
    hubDown = true;

    await expect(patchData({ ...ORIGINAL, "el-nps": 7 })).resolves.toMatchObject({ ok: true });
    await expect(patchData({ ...ORIGINAL, "el-nps": 9 })).resolves.toMatchObject({ ok: true });
    expect(hubValues()["el-nps"]).toBe(3);
    expect(await prisma.deletionCleanup.count()).toBe(1);

    hubDown = false;
    await prisma.deletionCleanup.updateMany({ data: { nextAttemptAt: new Date() } });
    await drainDeletionCleanups();

    expect(hubValues()["el-nps"]).toBe(9);
    expect(await prisma.deletionCleanup.count()).toBe(0);
  });
});

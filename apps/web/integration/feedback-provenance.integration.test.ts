/* eslint-disable turbo/no-undeclared-env-vars -- TEST_HUB_CONTRACT is an opt-in, disposable-stack test flag. */
import { expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TFeedbackSourceFormbricksMapping } from "@formbricks/types/feedback-source";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import {
  type TSurveyElement,
  ZSurveyMultipleChoiceMultiElement,
  ZSurveyMultipleChoiceSingleElement,
  ZSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import { createResponseWithQuotaEvaluation } from "@/app/api/v2/client/[workspaceId]/responses/lib/response";
import { ZResponseInputV2 } from "@/app/api/v2/client/[workspaceId]/responses/types/response";
import { resetDb } from "@/integration/reset-db";
import { env } from "@/lib/env";
import { reconcileFeedbackRecords } from "@/lib/feedback-source/reconcile";
import { transformResponseToFeedbackRecords } from "@/lib/feedback-source/transform";
import { getResponse } from "@/lib/response/service";
import { getSurvey } from "@/lib/survey/service";
import { listFeedbackRecords } from "@/modules/hub";
import { deleteFeedbackRecord } from "@/modules/hub/service";

// The ordinary Postgres harness has no Hub. Opt in only against an explicitly provisioned local
// Hub (same settings as the app), never an incidental remote HUB_API_URL from a developer's .env.
test.skipIf(process.env.TEST_HUB_CONTRACT !== "1")(
  "saved client answers survive real Hub ingestion, replay and readback",
  async () => {
    expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(env.HUB_API_URL).hostname);
    await resetDb();
    const organization = await prisma.organization.create({ data: { name: "Contract test" } });
    const workspace = await prisma.workspace.create({
      data: { name: "Feedback", organizationId: organization.id },
    });
    // Capture against authored choices first; subsequent changes must not reinterpret saved identity.
    const base = {
      required: false,
      headline: { default: "Colors" },
      choices: [
        { id: "blue", label: { default: "Blue" } },
        { id: "red", label: { default: "Red" } },
        { id: "other", label: { default: "Other" } },
      ],
    };
    const elements = [
      ZSurveyMultipleChoiceSingleElement.parse({ ...base, id: "single", type: "multipleChoiceSingle" }),
      ZSurveyMultipleChoiceMultiElement.parse({ ...base, id: "multi", type: "multipleChoiceMulti" }),
      ZSurveyRankingElement.parse({ ...base, id: "rank", type: "ranking" }),
    ];
    const surveyRow = await prisma.survey.create({
      data: {
        name: "Other provenance contract",
        workspaceId: workspace.id,
        type: "link",
        status: "inProgress",
        blocks: elements.map((element, index) => ({
          id: `block${index}`,
          name: element.id,
          elements: [element],
        })),
      },
    });

    const created = await createResponseWithQuotaEvaluation(
      ZResponseInputV2.parse({
        workspaceId: workspace.id,
        surveyId: surveyRow.id,
        contactId: null,
        singleUseId: null,
        displayId: null,
        finished: true,
        data: { single: "Blue", multi: ["Blue", "Blue"], rank: ["Old selection", "Blue"] },
        choiceIds: { single: ["other"], multi: ["blue", "other"], rank: [null, "other"] },
      })
    );
    await prisma.survey.update({
      where: { id: surveyRow.id },
      data: {
        blocks: surveyRow.blocks.map((block: TSurveyBlock) => ({
          ...block,
          elements: block.elements.map((element: TSurveyElement) => ({
            ...element,
            choices:
              "choices" in element
                ? element.choices
                    .filter((choice) => choice.id !== "other")
                    .map((choice) =>
                      choice.id === "blue" ? { ...choice, label: { default: "Azure" } } : choice
                    )
                : undefined,
          })),
        })),
      },
    });
    const survey = await getSurvey(surveyRow.id);
    if (!survey) throw new Error("Missing contract survey");
    const saved = await getResponse(created.id);
    if (!saved) throw new Error("Missing saved response");
    const now = new Date();
    const mappings: TFeedbackSourceFormbricksMapping[] = elements.map((element) => ({
      id: element.id,
      createdAt: now,
      feedbackSourceId: "contract",
      workspaceId: workspace.id,
      surveyId: survey.id,
      elementId: element.id,
      hubFieldType: "categorical",
      customFieldLabel: null,
    }));
    const tenantId = `taxonomy-contract-${survey.id}`;
    const records = transformResponseToFeedbackRecords(saved, survey, mappings, tenantId);
    try {
      await expect(reconcileFeedbackRecords(records, tenantId)).resolves.toMatchObject({
        created: 5,
        failures: [],
      });
      await expect(reconcileFeedbackRecords(records, tenantId)).resolves.toMatchObject({
        created: 0,
        reconciled: 5,
        failures: [],
      });
      const readback = await listFeedbackRecords({ tenant_id: tenantId, limit: 20 });
      expect(readback.error).toBeNull();
      expect(readback.data?.data).toHaveLength(5);
      const stored = readback.data?.data ?? [];
      expect(stored.find((record) => record.field_id === "single")).toMatchObject({
        value_id: "other",
        value_text: "Blue",
        metadata: { answer_origin: "write_in" },
      });
      expect(stored.find((record) => record.field_id === "multi__blue")).toMatchObject({
        value_id: "blue",
        value_text: "Azure",
        metadata: { answer_origin: "choice" },
      });
      expect(stored.find((record) => record.field_id === "multi__other")).toMatchObject({
        value_id: "other",
        value_text: "Blue",
        metadata: { answer_origin: "write_in" },
      });
      expect(stored.find((record) => record.field_id === "rank__other")).toMatchObject({
        value_number: 2,
        metadata: { answer_origin: "write_in", other_text: "Blue" },
      });
      expect(stored.find((record) => record.field_id === "rank__unknown_0")?.metadata).toMatchObject({
        answer_origin: "unknown",
      });
    } finally {
      const remaining = await listFeedbackRecords({ tenant_id: tenantId, limit: 20 });
      expect(remaining.error).toBeNull();
      for (const record of remaining.data?.data ?? []) {
        const deleted = await deleteFeedbackRecord(record.id);
        expect(deleted.error).toBeNull();
      }
      const cleaned = await listFeedbackRecords({ tenant_id: tenantId, limit: 20 });
      expect(cleaned.error).toBeNull();
      expect(cleaned.data?.data).toEqual([]);
    }
  }
);

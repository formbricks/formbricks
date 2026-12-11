import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import {
  ZSurveyMultipleChoiceMultiElement,
  ZSurveyMultipleChoiceSingleElement,
} from "@formbricks/types/surveys/elements";
import { updateResponseWithQuotaEvaluation } from "@/app/api/v1/client/[workspaceId]/responses/[responseId]/lib/response";
import { createResponseWithQuotaEvaluation } from "@/app/api/v2/client/[workspaceId]/responses/lib/response";
import { ZResponseInputV2 } from "@/app/api/v2/client/[workspaceId]/responses/types/response";
import { resetDb } from "@/integration/reset-db";
import { getResponse } from "@/lib/response/service";

beforeEach(resetDb);

const seed = async () => {
  const organization = await prisma.organization.create({ data: { name: "Provenance test" } });
  const workspace = await prisma.workspace.create({
    data: { name: "Feedback", organizationId: organization.id },
  });
  const survey = await prisma.survey.create({
    data: {
      name: "Other answers",
      type: "link",
      status: "inProgress",
      workspaceId: workspace.id,
      blocks: [
        {
          id: "choices",
          name: "Choices",
          elements: [
            ZSurveyMultipleChoiceMultiElement.parse({
              id: "colors",
              type: "multipleChoiceMulti",
              required: false,
              headline: { default: "Colors" },
              choices: [
                { id: "blue", label: { default: "Blue" } },
                { id: "other", label: { default: "Other" } },
              ],
            }),
            ZSurveyMultipleChoiceSingleElement.parse({
              id: "services",
              type: "multipleChoiceSingle",
              required: false,
              headline: { default: "Service" },
              choices: [
                { id: "service", label: { default: "Service" } },
                { id: "other", label: { default: "Other" } },
              ],
            }),
            ZSurveyMultipleChoiceSingleElement.parse({
              id: "fixed",
              type: "multipleChoiceSingle",
              required: false,
              headline: { default: "Fixed" },
              choices: [
                { id: "fixed-id", label: { default: "Fixed" } },
                { id: "second", label: { default: "Second" } },
              ],
            }),
          ],
        },
      ],
    },
  });
  return { workspaceId: workspace.id, surveyId: survey.id };
};

test("client create and response readback retain identities beside unchanged answer labels", async () => {
  const context = await seed();
  const created = await createResponseWithQuotaEvaluation(
    ZResponseInputV2.parse({
      ...context,
      finished: false,
      contactId: null,
      singleUseId: null,
      displayId: null,
      data: { colors: ["Blue", "Blue"] },
      choiceIds: { colors: ["blue", "other"] },
      meta: { source: "link" },
    })
  );

  await expect(getResponse(created.id)).resolves.toMatchObject({
    data: { colors: ["Blue", "Blue"] },
    meta: { source: "link", choiceIds: { colors: ["blue", "other"] } },
  });
});

test("partial updates preserve untouched identities and invalidate replaced legacy answers", async () => {
  const context = await seed();
  const created = await createResponseWithQuotaEvaluation(
    ZResponseInputV2.parse({
      ...context,
      finished: false,
      contactId: null,
      singleUseId: null,
      displayId: null,
      data: { colors: ["Blue", "Blue"], services: "Typed service" },
      choiceIds: { colors: ["blue", "other"], services: ["other"] },
      meta: { source: "link" },
    })
  );
  await updateResponseWithQuotaEvaluation({
    ...context,
    responseId: created.id,
    responseInput: { finished: false, data: { colors: ["Green"] } },
  });

  await expect(getResponse(created.id)).resolves.toMatchObject({
    data: { colors: ["Green"], services: "Typed service" },
    meta: { source: "link", choiceIds: { services: ["other"] } },
  });
  expect((await getResponse(created.id))?.meta?.choiceIds).not.toHaveProperty("colors");
});

test("create and update discard forged or cross-element IDs without guessing Other from text", async () => {
  const context = await seed();
  const created = await createResponseWithQuotaEvaluation(
    ZResponseInputV2.parse({
      ...context,
      finished: false,
      contactId: null,
      singleUseId: null,
      displayId: null,
      data: { colors: ["Blue", "Typed"], services: "Service", fixed: "Typed", missing: "Typed" },
      choiceIds: {
        colors: ["service", "invented"],
        services: ["blue"],
        fixed: ["other"],
        missing: ["other"],
      },
    })
  );
  expect(created.meta?.choiceIds).toEqual({ colors: [null, null], services: [null], fixed: [null] });
  await updateResponseWithQuotaEvaluation({
    ...context,
    responseId: created.id,
    responseInput: {
      finished: false,
      data: { colors: ["Blue", "Blue"], fixed: "Typed" },
      choiceIds: { colors: ["blue", "other"], fixed: ["other"] },
    },
  });
  expect((await getResponse(created.id))?.meta?.choiceIds).toEqual({
    colors: ["blue", "other"],
    services: [null],
    fixed: [null],
  });
  // Removing the authored choices later cannot reinterpret untouched historical identity.
  await prisma.survey.update({ where: { id: context.surveyId }, data: { blocks: [] } });
  await updateResponseWithQuotaEvaluation({
    ...context,
    responseId: created.id,
    responseInput: { finished: false, data: { services: "Changed" } },
  });
  expect((await getResponse(created.id))?.meta?.choiceIds).toEqual({
    colors: ["blue", "other"],
    fixed: [null],
  });
});

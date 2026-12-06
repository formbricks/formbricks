import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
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
    data: { name: "Other answers", type: "link", status: "inProgress", workspaceId: workspace.id },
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

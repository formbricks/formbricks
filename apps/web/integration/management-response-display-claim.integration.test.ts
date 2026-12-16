import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { createResponseWithQuotaEvaluation as createV1ManagementResponse } from "@/app/api/v1/management/responses/lib/response";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { updateResponseWithQuotaEvaluation as updateV2ManagementResponse } from "@/modules/api/v2/management/responses/[responseId]/lib/response";
import { createResponseWithQuotaEvaluation as createV2ManagementResponse } from "@/modules/api/v2/management/responses/lib/response";
import { ZResponseInput as ZV2ManagementResponseInput } from "@/modules/api/v2/management/responses/types/responses";

/**
 * ENG-2241, against the real schema. Display <-> Response is one-to-one. The v1 and v2 management
 * creates checked only that a caller-supplied `displayId` belongs to the survey, so naming a display
 * another response of the same survey already claims reached `response.create`, which succeeded and
 * silently moved the display off that response. Both now answer the same not-found they give a foreign
 * or missing display, and the display stays with the response that claimed it.
 */
beforeEach(async () => {
  await resetDb();
});

const seed = async () => {
  const organization = await prisma.organization.create({
    data: {
      name: "ENG-2241 org",
      // The v2 create refuses an organization without a billing row.
      billing: { create: { limits: { projects: null, monthly: { responses: null, miu: null } } } },
    },
  });
  const { workspaceId } = await createWorkspaceWithContactDirectory(organization.id, "ENG-2241 workspace");
  const survey = await prisma.survey.create({
    data: { name: "ENG-2241 survey", workspaceId, status: "inProgress" },
  });
  const claimedDisplay = await prisma.display.create({ data: { surveyId: survey.id } });
  const owner = await prisma.response.create({
    data: { surveyId: survey.id, displayId: claimedDisplay.id, finished: true, data: {} },
  });
  const freeDisplay = await prisma.display.create({ data: { surveyId: survey.id } });
  return {
    workspaceId,
    surveyId: survey.id,
    claimedDisplayId: claimedDisplay.id,
    ownerId: owner.id,
    freeDisplayId: freeDisplay.id,
  };
};

const expectClaimUntouched = async (surveyId: string, claimedDisplayId: string, ownerId: string) => {
  await expect(
    prisma.response.findMany({ where: { surveyId, displayId: claimedDisplayId }, select: { id: true } })
  ).resolves.toEqual([{ id: ownerId }]);
};

describe("management response creates with an already-claimed display (ENG-2241)", () => {
  test("v1 answers not-found and leaves the display with its response", async () => {
    const { workspaceId, surveyId, claimedDisplayId, ownerId } = await seed();

    await expect(
      createV1ManagementResponse({
        workspaceId,
        surveyId,
        displayId: claimedDisplayId,
        finished: true,
        data: {},
      })
    ).rejects.toThrow(new ResourceNotFoundError("Display", claimedDisplayId));

    await expectClaimUntouched(surveyId, claimedDisplayId, ownerId);
    await expect(prisma.response.count({ where: { surveyId } })).resolves.toBe(1);
  });

  test("v2 answers the uniform display not-found and leaves the display with its response", async () => {
    const { workspaceId, surveyId, claimedDisplayId, ownerId } = await seed();

    // Parsed with the route's own schema, so the fixture is the shape the route would hand over (this
    // directory is outside the typecheck).
    const result = await createV2ManagementResponse(
      workspaceId,
      ZV2ManagementResponseInput.parse({ surveyId, displayId: claimedDisplayId, finished: true, data: {} })
    );

    expect(result).toEqual({
      ok: false,
      error: { type: "not_found", details: [{ field: "display", issue: "not found" }] },
    });
    await expectClaimUntouched(surveyId, claimedDisplayId, ownerId);
    await expect(prisma.response.count({ where: { surveyId } })).resolves.toBe(1);
  });

  test("v1 and v2 still link an unclaimed display of the survey", async () => {
    const { workspaceId, surveyId, freeDisplayId } = await seed();
    const secondFree = await prisma.display.create({ data: { surveyId } });

    const v1 = await createV1ManagementResponse({
      workspaceId,
      surveyId,
      displayId: freeDisplayId,
      finished: true,
      data: {},
    });
    const v2 = await createV2ManagementResponse(
      workspaceId,
      ZV2ManagementResponseInput.parse({ surveyId, displayId: secondFree.id, finished: true, data: {} })
    );

    expect(v1.displayId).toBe(freeDisplayId);
    expect(v2.ok && v2.data.displayId).toBe(secondFree.id);
  });
});

describe("v2 management response update with the route's tenant anchor (ENG-2241)", () => {
  // A partial PUT body: the update writes exactly these columns. The route would first parse the full
  // `ZResponseUpdateSchema` shape, which this cast stands in for.
  const updateBody = (displayId: string | null) =>
    ({
      finished: true,
      data: {},
      contactId: null,
      displayId,
    }) as Parameters<typeof updateV2ManagementResponse>[2];

  test("keeps the response's own display, refuses another response's, and refuses another survey's", async () => {
    const { workspaceId, surveyId, claimedDisplayId, ownerId, freeDisplayId } = await seed();
    const anchor = { workspaceId, surveyId };
    const other = await prisma.response.create({ data: { surveyId, finished: true, data: {} } });
    const otherSurvey = await prisma.survey.create({
      data: { name: "ENG-2241 other survey", workspaceId, status: "inProgress" },
    });
    const otherSurveyDisplay = await prisma.display.create({ data: { surveyId: otherSurvey.id } });
    const displayNotFound = {
      ok: false,
      error: { type: "not_found", details: [{ field: "displayId", issue: "not found" }] },
    };

    // Re-sending the response's own display is an idempotent PUT.
    const own = await updateV2ManagementResponse(ownerId, anchor, updateBody(claimedDisplayId));
    expect(own.ok && own.data.displayId).toBe(claimedDisplayId);

    await expect(updateV2ManagementResponse(other.id, anchor, updateBody(claimedDisplayId))).resolves.toEqual(
      displayNotFound
    );
    await expect(
      updateV2ManagementResponse(other.id, anchor, updateBody(otherSurveyDisplay.id))
    ).resolves.toEqual(displayNotFound);
    await expectClaimUntouched(surveyId, claimedDisplayId, ownerId);

    const linked = await updateV2ManagementResponse(other.id, anchor, updateBody(freeDisplayId));
    expect(linked.ok && linked.data.displayId).toBe(freeDisplayId);
  });

  test("answers not-found for a response that no longer exists", async () => {
    const { workspaceId, surveyId, freeDisplayId } = await seed();

    await expect(
      updateV2ManagementResponse(
        "clqnfg59i000208i426pb4wcv",
        { workspaceId, surveyId },
        updateBody(freeDisplayId)
      )
    ).resolves.toEqual({
      ok: false,
      error: { type: "not_found", details: [{ field: "response", issue: "not found" }] },
    });
  });
});

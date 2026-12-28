import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { deleteResponsesAndDisplaysForSurvey } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/survey";
import { DELETE as deleteInternalResponse } from "@/app/api/internal/responses/[responseId]/route";
import { DELETE as deleteV3Response } from "@/app/api/v3/responses/[responseId]/route";
import { POST as batchDeleteV3Responses } from "@/app/api/v3/responses/batch-delete/route";
import { type TApiOwner, callRoute, createOwnerApiKey, seedOwner, signIn } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { deleteResponse as deleteV1Response } from "@/lib/response/service";
import { deleteResponse as deleteV2Response } from "@/modules/api/v2/management/responses/[responseId]/lib/response";
import { deleteContactInWorkspace } from "@/modules/ee/contacts/lib/contacts";
import { createSurveyInvites, getSurveyInviteSurvey } from "@/modules/survey-invites/lib/service";

/**
 * A survey invite and its response are deleted together (ADR 0078, spec 5.2), against real Postgres:
 * the response's side is a database trigger, so only the database proves it. Each way the code deletes a
 * response is called as its callers call it, and each fixture is built so that no other cascade can
 * remove the row: the invite has no contact when its response is deleted, and the response has no
 * contact when the invite's contact is deleted.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
// The app's delete revalidates the survey's pages, which needs a Next.js render the harness doesn't have.
vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/cache")>()),
  revalidatePath: vi.fn(),
}));
// Storage clean-up runs after a delete commits; the harness has no storage.
vi.mock("@/modules/storage/service", () => ({ deleteFile: vi.fn(), deleteSurveyUploadFolder: vi.fn() }));
// The harness runs without a licence; a contact on an invite needs the contacts licence.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => true),
}));

let owner: TApiOwner;
let apiKey: string;
let surveyId: string;

const seedSurvey = async (workspaceId: string): Promise<string> => {
  const survey = await prisma.survey.create({
    data: {
      name: "Delivery feedback",
      type: "link",
      status: "inProgress",
      workspaceId,
      visibility: "workspace",
    },
    select: { id: true },
  });
  await synchronizeAuthzedIntegrationFixture();
  return survey.id;
};

const makeInvite = async (
  options: { externalReference?: string; contactId?: string; workflowId?: string; survey?: string } = {}
) => {
  const survey = await getSurveyInviteSurvey(options.survey ?? surveyId);
  if (!survey) throw new Error("survey not found");
  const result = await createSurveyInvites({
    survey,
    organizationId: owner.organizationId,
    // The survey's Survey link.
    distributionId: null,
    rows: [
      {
        ...(options.externalReference ? { externalReference: options.externalReference } : {}),
        ...(options.contactId ? { contact: { id: options.contactId } } : {}),
      },
    ],
    onContactNotFound: "reject",
    source: options.workflowId ? "workflow" : "api",
    workflowId: options.workflowId ?? null,
  });
  if (!result.ok) throw new Error(`invite not created: ${result.reason}`);
  return result.invites[0];
};

/** A response tied to its invite, as the response calls write it once the link is answered. */
const answer = async (inviteId: string, options: { finished?: boolean; survey?: string } = {}) =>
  (
    await prisma.response.create({
      data: { surveyId: options.survey ?? surveyId, inviteId, finished: options.finished ?? true, data: {} },
      select: { id: true },
    })
  ).id;

const inviteExists = async (inviteId: string) =>
  (await prisma.surveyInvite.findUnique({ where: { id: inviteId }, select: { id: true } })) !== null;

const responseExists = async (responseId: string) =>
  (await prisma.response.findUnique({ where: { id: responseId }, select: { id: true } })) !== null;

beforeEach(async () => {
  await resetDb();
  owner = await seedOwner();
  apiKey = await createOwnerApiKey(owner);
  surveyId = await seedSurvey(owner.workspaceId);
});

describe("a deleted response takes its invite", () => {
  test("by hand, in the app", async () => {
    const { invite } = await makeInvite();
    const responseId = await answer(invite.id);
    const cookie = await signIn(owner);

    const deleted = await callRoute(deleteInternalResponse, {
      method: "DELETE",
      path: `/api/internal/responses/${responseId}`,
      params: { responseId },
      cookie,
    });

    expect(deleted.status).toBe(204);
    expect(await inviteExists(invite.id)).toBe(false);
  });

  test("by API v1", async () => {
    const { invite } = await makeInvite();
    const responseId = await answer(invite.id);

    await deleteV1Response(responseId);

    expect(await inviteExists(invite.id)).toBe(false);
  });

  test("by API v2", async () => {
    const { invite } = await makeInvite();
    const responseId = await answer(invite.id);

    const result = await deleteV2Response(responseId);

    expect(result.ok).toBe(true);
    expect(await inviteExists(invite.id)).toBe(false);
  });

  test("by API v3, one response and a batch", async () => {
    const [first, second, third] = [await makeInvite(), await makeInvite(), await makeInvite()];
    const single = await answer(first.invite.id);
    const batch = [await answer(second.invite.id), await answer(third.invite.id)];
    const untouched = await makeInvite();

    const deletedOne = await callRoute(deleteV3Response, {
      method: "DELETE",
      path: `/api/v3/responses/${single}`,
      params: { responseId: single },
      apiKey,
    });
    const deletedBatch = await callRoute(batchDeleteV3Responses, {
      method: "POST",
      path: `/api/v3/responses/batch-delete`,
      query: { workspaceId: owner.workspaceId },
      body: { ids: batch },
      apiKey,
    });

    expect(deletedOne.status).toBe(204);
    expect(deletedBatch.status).toBe(200);
    expect(await inviteExists(first.invite.id)).toBe(false);
    expect(await inviteExists(second.invite.id)).toBe(false);
    expect(await inviteExists(third.invite.id)).toBe(false);
    expect(await inviteExists(untouched.invite.id)).toBe(true);
  });

  test("an unfinished response too", async () => {
    const { invite } = await makeInvite();
    const responseId = await answer(invite.id, { finished: false });

    await deleteV1Response(responseId);

    expect(await inviteExists(invite.id)).toBe(false);
  });

  test("a survey reset removes started and completed invites and keeps unanswered ones", async () => {
    const completed = await makeInvite();
    const started = await makeInvite();
    const unanswered = await makeInvite();
    await answer(completed.invite.id);
    await answer(started.invite.id, { finished: false });

    await deleteResponsesAndDisplaysForSurvey(surveyId);

    expect(await inviteExists(completed.invite.id)).toBe(false);
    expect(await inviteExists(started.invite.id)).toBe(false);
    expect(await inviteExists(unanswered.invite.id)).toBe(true);
  });

  test("its link then finds no invite, and the same external reference makes a new one", async () => {
    const { invite } = await makeInvite({ externalReference: "order-1001" });
    const tokenHash = (
      await prisma.surveyInvite.findUniqueOrThrow({ where: { id: invite.id }, select: { tokenHash: true } })
    ).tokenHash;
    const responseId = await answer(invite.id);

    await deleteV1Response(responseId);

    // An unknown token is what shows "link invalid" (ADR 0091).
    expect(await prisma.surveyInvite.findUnique({ where: { tokenHash } })).toBeNull();
    const again = await makeInvite({ externalReference: "order-1001" });
    expect(again.created).toBe(true);
    expect(again.invite.id).not.toBe(invite.id);
  });
});

describe("what else takes an invite", () => {
  test("a deleted invite takes its response", async () => {
    const { invite } = await makeInvite();
    const responseId = await answer(invite.id);

    await prisma.surveyInvite.delete({ where: { id: invite.id } });

    expect(await responseExists(responseId)).toBe(false);
  });

  test("a deleted contact takes its invites and their responses, also a response without the contact", async () => {
    const contactId = (
      await prisma.contact.create({ data: { workspaceId: owner.workspaceId }, select: { id: true } })
    ).id;
    const answered = await makeInvite({ contactId });
    const unanswered = await makeInvite({ contactId });
    const responseId = await answer(answered.invite.id);

    await deleteContactInWorkspace(contactId, owner.workspaceId);

    expect(await inviteExists(answered.invite.id)).toBe(false);
    expect(await inviteExists(unanswered.invite.id)).toBe(false);
    expect(await responseExists(responseId)).toBe(false);
  });

  test("a deleted survey takes its invites", async () => {
    const { invite } = await makeInvite();

    await prisma.survey.delete({ where: { id: surveyId } });

    expect(await inviteExists(invite.id)).toBe(false);
  });

  test("a deleted workflow empties workflowId and keeps the invite and its source", async () => {
    const workflowId = (
      await prisma.workflow.create({
        data: { name: "Ask after delivery", workspaceId: owner.workspaceId, definition: {} },
        select: { id: true },
      })
    ).id;
    const { invite } = await makeInvite({ workflowId });

    await prisma.workflow.delete({ where: { id: workflowId } });

    expect(
      await prisma.surveyInvite.findUnique({
        where: { id: invite.id },
        select: { workflowId: true, source: true },
      })
    ).toEqual({ workflowId: null, source: "workflow" });
  });
});

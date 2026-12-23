import { afterAll, beforeAll, beforeEach, expect, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TBaseFilter } from "@formbricks/types/segment";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { sessionOf } from "@/integration/dashboards-fixture";
import { resetDb } from "@/integration/reset-db";
import { clearProjectionScopeReady, setProjectionScopeReady } from "@/lib/authzed/scope-readiness";
import { createV3SurveyResponseFromRawInput, patchV3SurveyResponse } from "../operations";

/**
 * ENG-7746 ticket 09: a survey PATCH targets a saved segment of the contact directory its workspace
 * uses, through the real v3 operations against PostgreSQL and SpiceDB, called the way the route and
 * the MCP tool call them.
 *
 * Layout: workspace A on directory D (shared segment S, another survey's private segment P); workspace
 * C on directory F (shared segment SF); workspace N with no directory. The owner holds every
 * permission; the member has no team, so survey.write on nothing.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

export const instance = "/api/v3/surveys";
export const ids = {
  organization: "",
  workspaceA: "",
  workspaceN: "",
  directoryD: "",
  owner: "",
  member: "",
  apiKey: "",
  segmentS: "",
  segmentSF: "",
  segmentP: "",
};

export const writeKeyOnA = (): TV3Authentication =>
  ({
    type: "apiKey",
    apiKeyId: ids.apiKey,
    organizationId: ids.organization,
    organizationAccess: { accessControl: { read: false, write: false } },
    workspacePermissions: [{ workspaceId: ids.workspaceA, workspaceName: "A", permission: "write" }],
  }) as never;

export const segmentIdOf = async (surveyId: string) =>
  (await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: { segmentId: true } })).segmentId;

export const planIsPro = {
  id: "clfilterplan0000000000001",
  connector: null,
  resource: {
    id: "clresrcplan00000000000001",
    root: { type: "attribute", contactAttributeKey: "plan" },
    qualifier: { operator: "equals" },
    value: "pro",
  },
} satisfies TBaseFilter;

const block = {
  id: "blockmain",
  name: "Main",
  elements: [{ id: "q1", type: "openText", headline: { "en-US": "Anything?" }, required: false }],
};

const createAppSurvey = async (workspaceId: string): Promise<string> => {
  const created = await createV3SurveyResponseFromRawInput({
    body: { workspaceId, name: "App survey", type: "app", blocks: [block] },
    authentication: sessionOf(ids.owner),
    requestId: "req",
    instance,
  });
  expect(created.status).toBe(201);
  return ((await created.json()) as { data: { id: string } }).data.id;
};

/** v3 create gives every app survey a private segment of its own, which carries its filters. */
export const createSurveyOnOwnSegment = async (
  workspaceId = ids.workspaceA
): Promise<{ surveyId: string; ownSegmentId: string }> => {
  const surveyId = await createAppSurvey(workspaceId);
  const ownSegmentId = await segmentIdOf(surveyId);
  expect(ownSegmentId).not.toBeNull();
  return { surveyId, ownSegmentId: ownSegmentId! };
};

export const target = (surveyId: string, targeting: unknown, authentication = sessionOf(ids.owner)) =>
  patchV3SurveyResponse({ surveyId, body: { targeting }, authentication, requestId: "req", instance });

export const invalidParamsOf = async (response: Response): Promise<string[]> =>
  ((await response.clone().json()) as { invalid_params?: { name: string }[] }).invalid_params?.map(
    ({ name }) => name
  ) ?? [];

beforeAll(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Segment targeting" } });
  ids.organization = organization.id;
  const a = await createWorkspaceWithContactDirectory(organization.id, "A");
  const c = await createWorkspaceWithContactDirectory(organization.id, "C");
  ids.workspaceA = a.workspaceId;
  ids.directoryD = a.directoryId;
  ids.workspaceN = (
    await prisma.workspace.create({
      data: { name: "N", organizationId: organization.id },
      select: { id: true },
    })
  ).id;

  const owner = await prisma.user.create({ data: { email: "owner@segment-targeting.test", name: "Owner" } });
  const member = await prisma.user.create({
    data: { email: "member@segment-targeting.test", name: "Member" },
  });
  await prisma.membership.createMany({
    data: [
      { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
      { accepted: true, organizationId: organization.id, role: "member", userId: member.id },
    ],
  });
  ids.owner = owner.id;
  ids.member = member.id;

  const key = await prisma.apiKey.create({
    data: {
      hashedKey: "segment-targeting-hash",
      label: "write-a",
      organizationId: organization.id,
      organizationAccess: { accessControl: { read: false, write: false } },
    },
  });
  await prisma.apiKeyWorkspace.create({
    data: { apiKeyId: key.id, permission: "write", workspaceId: a.workspaceId },
  });
  ids.apiKey = key.id;

  const segment = (workspaceId: string, directoryId: string, title: string, isPrivate = false) =>
    prisma.segment
      .create({ data: { title, isPrivate, workspaceId, directoryId, filters: [] }, select: { id: true } })
      .then(({ id }) => id);
  ids.segmentS = await segment(a.workspaceId, a.directoryId, "Shared in D");
  ids.segmentSF = await segment(c.workspaceId, c.directoryId, "Shared in F");
  ids.segmentP = await segment(a.workspaceId, a.directoryId, "Private in D", true);
  await prisma.contactAttributeKey.create({
    data: { key: "plan", name: "Plan", directoryId: a.directoryId, workspaceId: a.workspaceId },
  });

  await synchronizeAuthzedIntegrationFixture();
  await setProjectionScopeReady("survey", "integration");
}, 120_000);

afterAll(async () => {
  await clearProjectionScopeReady("survey");
});

beforeEach(() => {
  entitlement.contacts = true;
});

export { entitlement };

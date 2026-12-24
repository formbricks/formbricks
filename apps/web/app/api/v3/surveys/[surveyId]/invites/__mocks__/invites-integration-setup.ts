import { beforeEach, expect, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { POST as revokeRoute } from "@/app/api/v3/surveys/[surveyId]/invites/[inviteId]/revoke/route";
import {
  DELETE as deleteRoute,
  GET as getRoute,
} from "@/app/api/v3/surveys/[surveyId]/invites/[inviteId]/route";
import { POST as createRoute, GET as listRoute } from "@/app/api/v3/surveys/[surveyId]/invites/route";
import { type TApiOwner, callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";

/**
 * The Invites API against real Postgres and SpiceDB, called the way a client calls it: through the route
 * handlers with a key minted by the real `createApiKey` (spec 5.2, Testing Decisions seam 1). What these
 * prove is which rows a call leaves and what it answers: all or nothing, the same reference twice (also at
 * once), the link per caller, what can change in which status, 403 across workspaces, every limit at its
 * boundary. The rate limit has a file of its own, because the harness turns rate limiting off.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

// The harness runs without a licence. Contacts is granted by default and refused per test.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn().mockResolvedValue(true),
}));

export let owner: TApiOwner;
export let apiKey: string;

export const FUTURE = () => new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();

type TField = {
  name: string;
  source?: "ingested" | "computed";
  dataType?: "string" | "number";
  locked?: boolean;
};

const DEFAULT_FIELDS: TField[] = [
  { name: "agent" },
  { name: "orderValue", dataType: "number" },
  { name: "plan", locked: true },
  { name: "score", source: "computed", dataType: "number" },
];

export const seedSurvey = async (
  workspaceId: string,
  options: { type?: "link" | "app"; archived?: boolean; fields?: TField[] } = {}
): Promise<string> => {
  const survey = await prisma.survey.create({
    data: {
      name: "Delivery feedback",
      type: options.type ?? "link",
      status: "inProgress",
      workspaceId,
      archivedAt: options.archived ? new Date() : null,
      visibility: "workspace",
    },
    select: { id: true },
  });

  for (const [order, field] of (options.fields ?? DEFAULT_FIELDS).entries()) {
    const row = await prisma.embeddedData.create({
      data: {
        name: field.name,
        source: field.source ?? "ingested",
        dataType: field.dataType ?? "string",
        locked: field.locked ?? false,
        defaultValue: field.locked ? "basic" : undefined,
        surveyId: survey.id,
        workspaceId,
      },
      select: { id: true },
    });
    await prisma.surveyEmbeddedData.create({
      data: { workspaceId, surveyId: survey.id, embeddedDataId: row.id, storageKey: field.name, order },
    });
  }

  await synchronizeAuthzedIntegrationFixture();
  return survey.id;
};

/**
 * A create on the survey's Survey link unless the body names another distribution (or sets
 * `distributionId: undefined` to send none): every invite belongs to a Link (ADR 0116).
 */
export const create = async (surveyId: string, body: Record<string, unknown>, key = apiKey) =>
  callRoute(createRoute, {
    method: "POST",
    path: `/api/v3/surveys/${surveyId}/invites`,
    params: { surveyId },
    apiKey: key,
    body: {
      distributionId: await prisma.distribution
        .findFirst({ where: { surveyId, isSurveyLink: true }, select: { id: true } })
        .then((link) => link?.id),
      ...body,
    },
  });

export const list = (surveyId: string, query: Record<string, string | number> = {}, key = apiKey) =>
  callRoute(listRoute, {
    path: `/api/v3/surveys/${surveyId}/invites`,
    params: { surveyId },
    query,
    apiKey: key,
  });

export const read = (surveyId: string, inviteId: string, key = apiKey) =>
  callRoute(getRoute, {
    path: `/api/v3/surveys/${surveyId}/invites/${inviteId}`,
    params: { surveyId, inviteId },
    apiKey: key,
  });

export const revoke = (surveyId: string, inviteId: string, key = apiKey) =>
  callRoute(revokeRoute, {
    method: "POST",
    path: `/api/v3/surveys/${surveyId}/invites/${inviteId}/revoke`,
    params: { surveyId, inviteId },
    apiKey: key,
  });

export const remove = (surveyId: string, inviteId: string, key = apiKey) =>
  callRoute(deleteRoute, {
    method: "DELETE",
    path: `/api/v3/surveys/${surveyId}/invites/${inviteId}`,
    params: { surveyId, inviteId },
    apiKey: key,
  });

export const inviteCount = (surveyId: string) => prisma.surveyInvite.count({ where: { surveyId } });

export const createOne = async (surveyId: string, row: Record<string, unknown> = {}) => {
  const created = await create(surveyId, { invites: [row] });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.data[0] as { id: string; link: string; externalReference: string | null };
};

export const issueNames = (body: { invalid_params?: { name: string }[] }) =>
  (body.invalid_params ?? []).map((param) => param.name);

beforeEach(async () => {
  await resetDb();
  vi.mocked(getIsContactsEnabled).mockResolvedValue(true);
  owner = await seedOwner();
  apiKey = await createOwnerApiKey(owner);
});

import { expect } from "vitest";
import type { DistributionZodType } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import { POST as archiveRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/archive/route";
import { POST as pauseRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/pause/route";
import { POST as publishRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/publish/route";
import { POST as resumeRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/resume/route";
import {
  DELETE as deleteRoute,
  GET as getRoute,
  PATCH as patchRoute,
} from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/route";
import { POST as unarchiveRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/unarchive/route";
import { POST as createRoute, GET as listRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/route";
import { type TApiOwner, callRoute } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";

/**
 * The Distributions API called the way a client calls it, for its integration tests: through the route
 * handlers, with the test's own key unless a call names another.
 */

const ACTION_ROUTES = {
  publish: publishRoute,
  pause: pauseRoute,
  resume: resumeRoute,
  archive: archiveRoute,
  unarchive: unarchiveRoute,
} as const;

export type TDistributionAction = keyof typeof ACTION_ROUTES;

export const distributionsApi = (getKey: () => string) => {
  const seedSurvey = async (
    workspaceId: string,
    options: { type?: "link" | "app"; archived?: boolean; slug?: string } = {}
  ): Promise<string> => {
    const survey = await prisma.survey.create({
      data: {
        name: "Event feedback",
        type: options.type ?? "link",
        status: "inProgress",
        workspaceId,
        archivedAt: options.archived ? new Date() : null,
        visibility: "workspace",
        slug: options.slug,
      },
      select: { id: true },
    });
    await synchronizeAuthzedIntegrationFixture();
    return survey.id;
  };

  const surveyLinkOf = (surveyId: string) =>
    prisma.distribution.findFirstOrThrow({ where: { surveyId, isSurveyLink: true }, select: { id: true } });

  const createReadOnlyKey = async (target: TApiOwner): Promise<string> => {
    const { actualKey } = await createApiKey(target.organizationId, target.userId, {
      label: "read only",
      workspacePermissions: [{ workspaceId: target.workspaceId, permission: "read" }],
      organizationAccess: { accessControl: { read: false, write: false } },
    });
    await synchronizeAuthzedIntegrationFixture();
    return actualKey;
  };

  const list = (surveyId: string, query: Record<string, string | number> = {}, key = getKey()) =>
    callRoute(listRoute, {
      path: `/api/v3/surveys/${surveyId}/distributions`,
      params: { surveyId },
      query,
      apiKey: key,
    });

  const create = (surveyId: string, body: unknown, key = getKey()) =>
    callRoute(createRoute, {
      method: "POST",
      path: `/api/v3/surveys/${surveyId}/distributions`,
      params: { surveyId },
      apiKey: key,
      body,
    });

  const read = (surveyId: string, distributionId: string, key = getKey()) =>
    callRoute(getRoute, {
      path: `/api/v3/surveys/${surveyId}/distributions/${distributionId}`,
      params: { surveyId, distributionId },
      apiKey: key,
    });

  const patch = (surveyId: string, distributionId: string, body: unknown, key = getKey()) =>
    callRoute(patchRoute, {
      method: "PATCH",
      path: `/api/v3/surveys/${surveyId}/distributions/${distributionId}`,
      params: { surveyId, distributionId },
      apiKey: key,
      body,
    });

  const remove = (surveyId: string, distributionId: string, key = getKey()) =>
    callRoute(deleteRoute, {
      method: "DELETE",
      path: `/api/v3/surveys/${surveyId}/distributions/${distributionId}`,
      params: { surveyId, distributionId },
      apiKey: key,
    });

  const act = (action: TDistributionAction, surveyId: string, distributionId: string, key = getKey()) =>
    callRoute(ACTION_ROUTES[action], {
      method: "POST",
      path: `/api/v3/surveys/${surveyId}/distributions/${distributionId}/${action}`,
      params: { surveyId, distributionId },
      apiKey: key,
    });

  const namesOf = (body: { data: unknown }) => (body.data as { name: string }[]).map((d) => d.name);

  const createLink = async (surveyId: string, body: Record<string, unknown> = {}) => {
    const created = await create(surveyId, { name: "Newsletter", type: "link", ...body });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return (created.body as { data: DistributionZodType }).data;
  };

  const seedInvite = (surveyId: string, distributionId: string, workspaceId: string, n: number) =>
    prisma.surveyInvite.create({
      data: {
        surveyId,
        workspaceId,
        distributionId,
        tokenHash: `hash-${distributionId}-${n}`,
        tokenEncrypted: "encrypted",
        source: "api",
      },
    });

  return {
    seedSurvey,
    surveyLinkOf,
    createReadOnlyKey,
    list,
    create,
    read,
    patch,
    remove,
    act,
    namesOf,
    createLink,
    seedInvite,
  };
};

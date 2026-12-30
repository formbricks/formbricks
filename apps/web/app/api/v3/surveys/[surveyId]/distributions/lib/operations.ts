import "server-only";
import { logger } from "@formbricks/logger";
import { skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { capInvalidParams } from "@/app/api/v3/lib/invalid-params";
import { buildKeysetPage } from "@/app/api/v3/lib/keyset-cursor";
import {
  type InvalidParam,
  createdResponse,
  noContentResponse,
  problemBadRequest,
  problemConflict,
  problemForbidden,
  problemUnprocessableContent,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { refuseUnlessV3SurveyVisible } from "@/app/api/v3/responses/lib/visibility";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { DISTRIBUTIONS_PER_SURVEY_MAX } from "@/modules/distributions/lib/limits";
import { listDistributions } from "@/modules/distributions/lib/list";
import {
  type TDistributionRecord,
  type TDistributionSettingsInput,
  type TDistributionSurvey,
  createDistribution,
  deleteDistribution,
  getDistribution,
  getDistributionSurvey,
  moveDistribution,
  updateDistribution,
} from "@/modules/distributions/lib/service";
import { getDistributionStats } from "@/modules/distributions/lib/stats";
import { EMPTY_DISTRIBUTION_STATS } from "@/modules/distributions/lib/stats-math";
import type { TDistributionAction } from "@/modules/distributions/lib/status";
import { getIsSpamProtectionEnabled } from "@/modules/ee/license-check/lib/utils";
import { DISTRIBUTIONS_CURSOR_KIND, parseV3DistributionsListQuery } from "./list-query";
import type { TV3CreateDistributionBody, TV3PatchDistributionBody } from "./schemas";
import { toV3DistributionResource } from "./serializers";

/**
 * The operations of `/api/v3/surveys/{surveyId}/distributions` (spec "API v3, MCP, workflows"). Each
 * returns a `Response` for every outcome and never throws, because two callers use them: the REST routes,
 * and the MCP tools, which call them directly with no wrapper.
 *
 * Access follows the survey: reading needs read on the workspace and `survey.read`; every change needs
 * write on the workspace and `survey.write`. A survey the caller can't see, a distribution of another
 * survey and an unknown distribution all answer the same 403.
 *
 * The audit event is filled here, through the `auditLog` the entry point hands in: ids, type and status,
 * never a PIN, a link or the share card's text.
 */

type TOperationContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

type TAccess = { survey: TDistributionSurvey; organizationId: string };

const CACHE = "private, no-store";

const authorizeSurvey = async (
  surveyId: string,
  level: "read" | "write",
  { authentication, requestId, instance }: TOperationContext
): Promise<Response | TAccess> => {
  const survey = await getDistributionSurvey(surveyId);
  if (!survey) return problemForbidden(requestId, undefined, instance);

  const access = await requireV3WorkspaceAccess(
    authentication,
    survey.workspaceId,
    level === "read" ? "read" : "readWrite",
    requestId,
    instance
  );
  if (access instanceof Response) return access;

  const refused = await refuseUnlessV3SurveyVisible(
    authentication,
    level === "read" ? "survey.read" : "survey.write",
    { type: "survey", id: survey.id },
    requestId,
    instance
  );
  if (refused) return refused;

  return { survey, organizationId: access.organizationId };
};

/**
 * The checks that depend on the instance and the organization's plan, before anything is written:
 * pretty URLs exist only on self-hosted instances, and reCAPTCHA needs spam protection.
 */
const refuseUnavailableSettings = async (
  input: TDistributionSettingsInput,
  organizationId: string,
  { requestId, instance }: TOperationContext
): Promise<Response | null> => {
  if (input.slug && IS_FORMBRICKS_CLOUD) {
    return problemForbidden(
      requestId,
      "Pretty URLs are only available on self-hosted instances.",
      instance,
      "pretty_urls_not_available"
    );
  }
  if (input.recaptcha?.enabled && !(await getIsSpamProtectionEnabled(organizationId))) {
    return problemForbidden(
      requestId,
      "Spam protection is not enabled for this organization.",
      instance,
      "spam_protection_not_enabled"
    );
  }
  return null;
};

const toResource = async (survey: TDistributionSurvey, distribution: TDistributionRecord) => {
  const stats = await getDistributionStats({ survey, distributions: [distribution] });
  return toV3DistributionResource(distribution, {
    defaultLanguage: survey.defaultLanguage,
    stats: stats.get(distribution.id) ?? EMPTY_DISTRIBUTION_STATS,
  });
};

const unprocessable = (issues: InvalidParam[], { requestId, instance }: TOperationContext, detail: string) =>
  problemUnprocessableContent(requestId, detail, {
    invalid_params: capInvalidParams(issues, "distribution", "request"),
    instance,
  });

const slugTaken = ({ requestId, instance }: TOperationContext) =>
  problemConflict(requestId, "Another survey or distribution already uses this pretty URL.", instance, {
    code: "distribution_slug_taken",
  });

const surveyLinkNotRemovable = (verb: string, { requestId, instance }: TOperationContext) =>
  problemConflict(
    requestId,
    `The Survey link can't be ${verb}: every link made before distributions opens it. Pause it instead.`,
    instance,
    { code: "survey_link_not_removable" }
  );

const ACTION_HINTS: Record<TDistributionAction, string> = {
  publish: "Only a draft can be published.",
  pause: "Only an active distribution can be paused.",
  resume: "Only a paused distribution can be resumed.",
  archive: "Only an active or paused distribution can be archived; delete a draft instead.",
  unarchive: "Only an archived distribution can be unarchived.",
};

const failed = (error: unknown, operation: string, ctx: TOperationContext, logContext: object) =>
  mapV3ThrownError(error, {
    log: logger.withContext({ requestId: ctx.requestId, ...logContext }),
    requestId: ctx.requestId,
    instance: ctx.instance,
    operation,
  });

const settingsOf = (
  body: TV3CreateDistributionBody | TV3PatchDistributionBody
): TDistributionSettingsInput => ({
  name: body.name,
  access: body.access,
  pin: body.pin,
  isVerifyEmailEnabled: body.isVerifyEmailEnabled,
  recaptcha: body.recaptcha,
  finishLater: body.finishLater,
  shareCard: body.shareCard,
  slug: body.slug,
});

/** `GET /api/v3/surveys/{surveyId}/distributions` → 200 `{ data, meta }`. */
export async function listV3SurveyDistributions({
  surveyId,
  searchParams,
  ...ctx
}: TOperationContext & { surveyId: string; searchParams: URLSearchParams }): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "read", ctx);
    if (access instanceof Response) return access;

    // Parsed after authorization, so a caller who can't see the survey learns nothing from a 400.
    const parsed = parseV3DistributionsListQuery(access.survey.id, searchParams);
    if (!parsed.ok) {
      return problemBadRequest(ctx.requestId, "The query parameters are invalid.", {
        invalid_params: parsed.invalidParams,
        instance: ctx.instance,
      });
    }

    const { query } = parsed;
    const { rows, totalCount } = await listDistributions({
      filter: query.filter,
      direction: query.sortBy === "-createdAt" ? "desc" : "asc",
      limit: query.limit,
      after: query.after,
      includeTotalCount: query.includeTotalCount,
    });
    const { page, nextCursor } = buildKeysetPage({
      rows,
      limit: query.limit,
      kind: DISTRIBUTIONS_CURSOR_KIND,
      sortBy: query.sortBy,
      fp: query.fingerprint,
      sortValue: (row) => row.createdAt,
    });

    const stats = await getDistributionStats({ survey: access.survey, distributions: page });
    return successListResponse(
      page.map((distribution) =>
        toV3DistributionResource(distribution, {
          defaultLanguage: access.survey.defaultLanguage,
          stats: stats.get(distribution.id) ?? EMPTY_DISTRIBUTION_STATS,
        })
      ),
      { limit: query.limit, nextCursor, totalCount },
      { requestId: ctx.requestId, cache: CACHE }
    );
  } catch (error) {
    return failed(error, "distributions.list", ctx, { surveyId });
  }
}

/** `GET /api/v3/surveys/{surveyId}/distributions/{distributionId}` → 200 `{ data }`. */
export async function getV3SurveyDistribution({
  surveyId,
  distributionId,
  ...ctx
}: TOperationContext & { surveyId: string; distributionId: string }): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "read", ctx);
    if (access instanceof Response) return access;

    const distribution = await getDistribution(access.survey.id, distributionId);
    if (!distribution) return problemForbidden(ctx.requestId, undefined, ctx.instance);

    return successResponse(await toResource(access.survey, distribution), {
      requestId: ctx.requestId,
      cache: CACHE,
    });
  } catch (error) {
    return failed(error, "distributions.get", ctx, { surveyId, distributionId });
  }
}

/** `POST /api/v3/surveys/{surveyId}/distributions` → 201 `{ data }`, a draft. */
export async function createV3SurveyDistribution({
  surveyId,
  body,
  ...ctx
}: TOperationContext & { surveyId: string; body: TV3CreateDistributionBody }): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "write", ctx);
    if (access instanceof Response) return access;

    const input = settingsOf(body);
    const unavailable = await refuseUnavailableSettings(input, access.organizationId, ctx);
    if (unavailable) return unavailable;

    const result = await createDistribution({
      survey: access.survey,
      type: body.type,
      input: { ...input, name: body.name },
    });
    if (!result.ok) {
      switch (result.reason) {
        case "survey_not_link":
          return unprocessable(
            [{ name: "surveyId", reason: "Only link surveys have distributions; this is an app survey." }],
            ctx,
            "The survey has no distributions."
          );
        case "survey_archived":
          return problemConflict(
            ctx.requestId,
            "The survey is archived, so it takes no new distributions.",
            ctx.instance,
            { code: "survey_archived" }
          );
        case "limit_exceeded":
          return unprocessable(
            [
              {
                name: "surveyId",
                reason: `A survey holds at most ${DISTRIBUTIONS_PER_SURVEY_MAX} distributions, its Survey link included. Delete one first; archived distributions count too.`,
                code: "limit_exceeded",
              },
            ],
            ctx,
            "The survey has as many distributions as it can hold."
          );
        case "slug_taken":
          return slugTaken(ctx);
        case "invalid":
          return unprocessable(result.issues, ctx, "The distribution's settings don't fit it or its survey.");
      }
    }

    if (ctx.auditLog) {
      ctx.auditLog.targetId = result.distribution.id;
      ctx.auditLog.organizationId = access.organizationId;
      ctx.auditLog.newObject = {
        surveyId: access.survey.id,
        type: result.distribution.type,
        status: result.distribution.status,
      };
    }

    return createdResponse(await toResource(access.survey, result.distribution), {
      location: `/api/v3/surveys/${access.survey.id}/distributions/${result.distribution.id}`,
      requestId: ctx.requestId,
      cache: CACHE,
    });
  } catch (error) {
    return failed(error, "distributions.create", ctx, { surveyId });
  }
}

/** `PATCH /api/v3/surveys/{surveyId}/distributions/{distributionId}` → 200 `{ data }`. */
export async function updateV3SurveyDistribution({
  surveyId,
  distributionId,
  body,
  ...ctx
}: TOperationContext & {
  surveyId: string;
  distributionId: string;
  body: TV3PatchDistributionBody;
}): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "write", ctx);
    if (access instanceof Response) return access;

    const input = settingsOf(body);
    const unavailable = await refuseUnavailableSettings(input, access.organizationId, ctx);
    if (unavailable) return unavailable;

    const result = await updateDistribution({
      survey: access.survey,
      distributionId,
      input,
      ...(body.expectedUpdatedAt === undefined
        ? {}
        : { expectedUpdatedAt: new Date(body.expectedUpdatedAt) }),
    });
    if (!result.ok) {
      switch (result.reason) {
        case "not_found":
          return problemForbidden(ctx.requestId, undefined, ctx.instance);
        case "stale": {
          const currentUpdatedAt = result.currentUpdatedAt.toISOString();
          return problemConflict(
            ctx.requestId,
            `The distribution changed since it was last read; updatedAt is now ${currentUpdatedAt}. Re-read the distribution and retry.`,
            ctx.instance,
            { details: { expectedUpdatedAt: body.expectedUpdatedAt, currentUpdatedAt } }
          );
        }
        case "slug_taken":
          return slugTaken(ctx);
        case "invalid":
          return unprocessable(result.issues, ctx, "The distribution's settings don't fit it or its survey.");
      }
    }

    if (ctx.auditLog) {
      // The names of the changed fields, never their values: a PIN or the share card's text stays out.
      ctx.auditLog.targetId = distributionId;
      ctx.auditLog.organizationId = access.organizationId;
      ctx.auditLog.newObject = {
        surveyId: access.survey.id,
        changedFields: Object.keys(body).filter(
          (key) => key !== "expectedUpdatedAt" && body[key as keyof typeof body] !== undefined
        ),
      };
    }

    return successResponse(await toResource(access.survey, result.distribution), {
      requestId: ctx.requestId,
      cache: CACHE,
    });
  } catch (error) {
    return failed(error, "distributions.update", ctx, { surveyId, distributionId });
  }
}

/**
 * `POST /api/v3/surveys/{surveyId}/distributions/{distributionId}/{action}` → 200 `{ data }`, also on a
 * repeat, which changes nothing and writes no event.
 */
export async function moveV3SurveyDistribution({
  surveyId,
  distributionId,
  action,
  ...ctx
}: TOperationContext & {
  surveyId: string;
  distributionId: string;
  action: TDistributionAction;
}): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "write", ctx);
    if (access instanceof Response) return access;

    const result = await moveDistribution({ surveyId: access.survey.id, distributionId, action });
    if (!result.ok) {
      if (result.reason === "not_found") return problemForbidden(ctx.requestId, undefined, ctx.instance);
      if (result.reason === "survey_link") return surveyLinkNotRemovable("archived", ctx);
      return problemConflict(
        ctx.requestId,
        `${ACTION_HINTS[action]} This distribution is ${result.status}.`,
        ctx.instance,
        { code: "invalid_distribution_state", details: { status: result.status, action } }
      );
    }

    if (!result.changed) {
      skipV3AuditLog(ctx.auditLog);
    } else if (ctx.auditLog) {
      ctx.auditLog.targetId = distributionId;
      ctx.auditLog.organizationId = access.organizationId;
      ctx.auditLog.oldObject = { status: result.before };
      ctx.auditLog.newObject = { status: result.distribution.status, action };
    }

    return successResponse(await toResource(access.survey, result.distribution), {
      requestId: ctx.requestId,
      cache: CACHE,
    });
  } catch (error) {
    return failed(error, `distributions.${action}`, ctx, { surveyId, distributionId });
  }
}

/** `DELETE /api/v3/surveys/{surveyId}/distributions/{distributionId}` → 204. */
export async function deleteV3SurveyDistribution({
  surveyId,
  distributionId,
  ...ctx
}: TOperationContext & { surveyId: string; distributionId: string }): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "write", ctx);
    if (access instanceof Response) return access;

    const result = await deleteDistribution({ surveyId: access.survey.id, distributionId });
    if (!result.ok) {
      switch (result.reason) {
        case "not_found":
          return problemForbidden(ctx.requestId, undefined, ctx.instance);
        case "survey_link":
          return surveyLinkNotRemovable("deleted", ctx);
        case "has_responses":
          return problemConflict(
            ctx.requestId,
            "A distribution with responses can't be deleted. Archive or pause it instead.",
            ctx.instance,
            { code: "distribution_has_responses" }
          );
      }
    }

    if (ctx.auditLog) {
      ctx.auditLog.targetId = distributionId;
      ctx.auditLog.organizationId = access.organizationId;
      ctx.auditLog.oldObject = {
        id: result.deleted.id,
        surveyId: access.survey.id,
        type: result.deleted.type,
        status: result.deleted.status,
        invitesDeleted: result.deleted.invites,
      };
    }

    return noContentResponse({ requestId: ctx.requestId });
  } catch (error) {
    return failed(error, "distributions.delete", ctx, { surveyId, distributionId });
  }
}

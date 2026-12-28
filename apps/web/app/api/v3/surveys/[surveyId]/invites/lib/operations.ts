import "server-only";
import { logger } from "@formbricks/logger";
import { skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { getV3AuthorizationActor, requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { capInvalidParams } from "@/app/api/v3/lib/invalid-params";
import { buildKeysetPage } from "@/app/api/v3/lib/keyset-cursor";
import {
  applyV3OperationRateLimit,
  reserveV3OperationRateLimit,
} from "@/app/api/v3/lib/operation-rate-limit";
import {
  type InvalidParam,
  noContentResponse,
  problemBadRequest,
  problemConflict,
  problemContactsNotEntitled,
  problemForbidden,
  problemUnprocessableContent,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { refuseUnlessV3SurveyVisible } from "@/app/api/v3/responses/lib/visibility";
import { can } from "@/lib/authorization";
import { getWorkspaceAuthorizationAction } from "@/lib/authorization/permission-action";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import {
  type TSurveyInviteStateRefusal,
  deleteSurveyInvite,
  revokeSurveyInvite,
  updateSurveyInvite,
} from "@/modules/survey-invites/lib/changes";
import { SURVEY_INVITES_MAX_ROWS_PER_CREATE } from "@/modules/survey-invites/lib/limits";
import { listSurveyInvites } from "@/modules/survey-invites/lib/list";
import {
  type TSurveyInviteSurvey,
  createSurveyInvites,
  getSurveyInvite,
  getSurveyInviteSurvey,
} from "@/modules/survey-invites/lib/service";
import { SURVEY_INVITES_CURSOR_KIND, parseV3SurveyInvitesListQuery } from "./list-query";
import type { TV3CreateSurveyInvitesBody, TV3PatchSurveyInviteBody } from "./schemas";
import { toV3SurveyInviteResource } from "./serializers";

/**
 * The six operations of `/api/v3/surveys/{surveyId}/invites` (spec 5.2). Each returns a `Response` for
 * every outcome and never throws, because two callers use them: the REST routes, and the MCP tools, which
 * call them directly with no wrapper.
 *
 * Access follows the survey's responses (ADR 0077): reading needs what reading the survey's responses
 * needs; every write needs write on the workspace and on the survey. A survey the caller can't see, an
 * invite of another survey and an unknown invite all answer the same 403.
 *
 * The audit event is written here, through the `auditLog` the entry point hands in, never by the survey
 * invites module: the Create invite step runs the same create and writes none.
 */

type TOperationContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

type TAccess = { survey: TSurveyInviteSurvey; organizationId: string; canSeeLinks: boolean };

/**
 * Resolve the survey from its id and authorize the caller on it. `canSeeLinks` is true for a caller who
 * can write: an API key with write on the workspace, or a user who can edit the survey (ADR 0077).
 */
const authorizeSurvey = async (
  surveyId: string,
  level: "read" | "write",
  { authentication, requestId, instance }: TOperationContext
): Promise<Response | TAccess> => {
  const survey = await getSurveyInviteSurvey(surveyId);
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
    level === "read" ? "survey.response_read" : "survey.write",
    { type: "survey", id: survey.id },
    requestId,
    instance
  );
  if (refused) return refused;

  return {
    survey,
    organizationId: access.organizationId,
    canSeeLinks: level === "write" || (await canWriteSurvey(authentication, survey)),
  };
};

const canWriteSurvey = async (
  authentication: TV3Authentication,
  survey: TSurveyInviteSurvey
): Promise<boolean> => {
  const actor = getV3AuthorizationActor(authentication);
  if (!actor) return false;
  const [workspace, surveyWrite] = await Promise.all([
    can(actor, getWorkspaceAuthorizationAction("readWrite"), { type: "workspace", id: survey.workspaceId }),
    can(actor, "survey.write", { type: "survey", id: survey.id }),
  ]);
  return workspace && surveyWrite;
};

const invalidState = (refusal: TSurveyInviteStateRefusal, requestId: string, instance: string): Response => {
  const detail = {
    embeddedData: "Embedded Data can change only while the invite was never opened and is not revoked.",
    expiresAt: "The expiry can change only until the invite is completed or revoked.",
    revoke: "A completed invite can't be revoked.",
    delete: "An invite that has a response can't be deleted. Delete the response; the invite goes with it.",
  }[refusal.field];
  return problemConflict(requestId, `${detail} This invite is ${refusal.status}.`, instance, {
    code: "invalid_invite_state",
    details: { status: refusal.status, field: refusal.field },
  });
};

const unprocessable = (issues: InvalidParam[], requestId: string, instance: string, detail: string) =>
  problemUnprocessableContent(requestId, detail, {
    invalid_params: capInvalidParams(issues, "invites", "request"),
    instance,
  });

const failed = (error: unknown, operation: string, ctx: TOperationContext, logContext: object) =>
  mapV3ThrownError(error, {
    log: logger.withContext({ requestId: ctx.requestId, ...logContext }),
    requestId: ctx.requestId,
    instance: ctx.instance,
    operation,
  });

/** `GET /api/v3/surveys/{surveyId}/invites` → 200 `{ data, meta }`. */
export async function listV3SurveyInvites({
  surveyId,
  searchParams,
  ...ctx
}: TOperationContext & { surveyId: string; searchParams: URLSearchParams }): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "read", ctx);
    if (access instanceof Response) return access;

    // Parsed after authorization, so a caller who can't see the survey learns nothing from a 400.
    const parsed = parseV3SurveyInvitesListQuery(access.survey.id, searchParams);
    if (!parsed.ok) {
      return parsed.status === 422
        ? problemUnprocessableContent(ctx.requestId, "The query is over a limit.", {
            invalid_params: parsed.invalidParams,
            instance: ctx.instance,
          })
        : problemBadRequest(ctx.requestId, "The query parameters are invalid.", {
            invalid_params: parsed.invalidParams,
            instance: ctx.instance,
          });
    }

    const { query } = parsed;
    const now = new Date();
    const { rows, totalCount } = await listSurveyInvites({
      filter: query.filter,
      direction: query.sortBy === "-createdAt" ? "desc" : "asc",
      limit: query.limit,
      after: query.after,
      includeTotalCount: query.includeTotalCount,
      now,
    });

    const { page, nextCursor } = buildKeysetPage({
      rows,
      limit: query.limit,
      kind: SURVEY_INVITES_CURSOR_KIND,
      sortBy: query.sortBy,
      fp: query.fingerprint,
      sortValue: (row) => row.createdAt,
    });

    return successListResponse(
      page.map((invite) =>
        toV3SurveyInviteResource(invite, {
          withLink: access.canSeeLinks,
          now,
          surveyLinkId: access.survey.surveyLinkId,
        })
      ),
      { limit: query.limit, nextCursor, totalCount },
      { requestId: ctx.requestId, cache: "private, no-store" }
    );
  } catch (error) {
    return failed(error, "surveyInvites.list", ctx, { surveyId });
  }
}

/** `GET /api/v3/surveys/{surveyId}/invites/{inviteId}` → 200 `{ data }`. */
export async function getV3SurveyInvite({
  surveyId,
  inviteId,
  ...ctx
}: TOperationContext & { surveyId: string; inviteId: string }): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "read", ctx);
    if (access instanceof Response) return access;

    const invite = await getSurveyInvite(access.survey.id, inviteId);
    if (!invite) return problemForbidden(ctx.requestId, undefined, ctx.instance);

    return successResponse(
      toV3SurveyInviteResource(invite, {
        withLink: access.canSeeLinks,
        now: new Date(),
        surveyLinkId: access.survey.surveyLinkId,
      }),
      {
        requestId: ctx.requestId,
        cache: "private, no-store",
      }
    );
  } catch (error) {
    return failed(error, "surveyInvites.get", ctx, { surveyId, inviteId });
  }
}

/**
 * `POST /api/v3/surveys/{surveyId}/invites` → 201 when it made an invite, 200 when every row existed.
 *
 * The create budgets are charged here rather than by the route wrapper, so the MCP tool spends from the
 * same ones: one call from the call budget, and every row from the invite budget. A call over either
 * makes nothing. Rows that are refused before they are checked are given back.
 */
export async function createV3SurveyInvites({
  surveyId,
  body,
  maxRows = SURVEY_INVITES_MAX_ROWS_PER_CREATE,
  ...ctx
}: TOperationContext & {
  surveyId: string;
  body: TV3CreateSurveyInvitesBody;
  maxRows?: number;
}): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "write", ctx);
    if (access instanceof Response) return access;

    const callRefused = await applyV3OperationRateLimit({
      config: rateLimitConfigs.api.v3SurveyInviteCreateCalls,
      ...ctx,
    });
    if (callRefused) {
      skipV3AuditLog(ctx.auditLog);
      return callRefused;
    }

    const reservation = await reserveV3OperationRateLimit({
      config: rateLimitConfigs.api.v3SurveyInvitesCreated,
      authentication: ctx.authentication,
      requestId: ctx.requestId,
      instance: ctx.instance,
      requested: body.invites.length,
    });
    if ("refused" in reservation) {
      skipV3AuditLog(ctx.auditLog);
      return reservation.refused;
    }

    const result = await createSurveyInvites({
      survey: access.survey,
      organizationId: access.organizationId,
      distributionId: body.distributionId,
      rows: body.invites,
      onContactNotFound: body.onContactNotFound,
      source: "api",
      maxRows,
    });

    await reservation.settle(result.ok || result.reason === "invalid_rows" ? body.invites.length : 0);

    if (!result.ok) {
      switch (result.reason) {
        case "too_many_rows":
          return unprocessable(
            [
              {
                name: "invites",
                reason: `At most ${result.maxRows} invites per call; this one has ${body.invites.length}. Send them in smaller batches.`,
                code: "limit_exceeded",
              },
            ],
            ctx.requestId,
            ctx.instance,
            "Too many invites in one call."
          );
        case "survey_not_link":
          return unprocessable(
            [{ name: "surveyId", reason: "Only link surveys take invites; this is an app survey." }],
            ctx.requestId,
            ctx.instance,
            "The survey doesn't take invites."
          );
        case "survey_archived":
          return problemConflict(
            ctx.requestId,
            "The survey is archived, so it takes no new invites.",
            ctx.instance,
            {
              code: "survey_archived",
            }
          );
        case "distribution_not_found":
        case "distribution_not_link":
          return unprocessable(
            [
              {
                name: "distributionId",
                reason:
                  result.reason === "distribution_not_found"
                    ? "No distribution of this survey has this ID."
                    : "Only a Link distribution holds invites; a QR code, Social post or embed doesn't.",
                code: "invalid_reference",
              },
            ],
            ctx.requestId,
            ctx.instance,
            "The distribution doesn't take invites."
          );
        case "distribution_archived":
          return problemConflict(
            ctx.requestId,
            "The Link is archived, so it takes no new invites.",
            ctx.instance,
            { code: "distribution_archived" }
          );
        case "contacts_not_entitled":
          return problemContactsNotEntitled(ctx.requestId, ctx.instance);
        case "invalid_rows":
          return unprocessable(
            result.issues,
            ctx.requestId,
            ctx.instance,
            "One or more rows can't be made; nothing was made."
          );
      }
    }

    const now = new Date();
    const made = result.invites.filter(({ created }) => created).length;
    if (ctx.auditLog) {
      // Counts and the survey, never values or links. A call with one row also names its invite.
      if (result.invites.length === 1) ctx.auditLog.targetId = result.invites[0].invite.id;
      ctx.auditLog.organizationId = access.organizationId;
      ctx.auditLog.newObject = {
        surveyId: access.survey.id,
        distributionId: body.distributionId,
        requested: result.invites.length,
        created: made,
        existing: result.invites.length - made,
      };
    }

    return successResponse(
      result.invites.map(({ invite, created }) => ({
        ...toV3SurveyInviteResource(invite, {
          withLink: true,
          now,
          surveyLinkId: access.survey.surveyLinkId,
        }),
        created,
      })),
      { requestId: ctx.requestId, cache: "private, no-store", status: made > 0 ? 201 : 200 }
    );
  } catch (error) {
    return failed(error, "surveyInvites.create", ctx, { surveyId });
  }
}

/** `PATCH /api/v3/surveys/{surveyId}/invites/{inviteId}` → 200 `{ data }`. */
export async function updateV3SurveyInvite({
  surveyId,
  inviteId,
  body,
  ...ctx
}: TOperationContext & {
  surveyId: string;
  inviteId: string;
  body: TV3PatchSurveyInviteBody;
}): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "write", ctx);
    if (access instanceof Response) return access;

    const result = await updateSurveyInvite({ survey: access.survey, inviteId, patch: body });
    if (!result.ok) {
      if (result.reason === "not_found") return problemForbidden(ctx.requestId, undefined, ctx.instance);
      if (result.reason === "invalid_state") return invalidState(result, ctx.requestId, ctx.instance);
      return unprocessable(
        result.issues,
        ctx.requestId,
        ctx.instance,
        "The change conflicts with the survey."
      );
    }

    if (ctx.auditLog) {
      // The changed field names and the expiry, never an Embedded Data value.
      ctx.auditLog.targetId = inviteId;
      ctx.auditLog.organizationId = access.organizationId;
      ctx.auditLog.oldObject = { expiresAt: result.before.expiresAt?.toISOString() ?? null };
      ctx.auditLog.newObject = {
        expiresAt: result.invite.expiresAt?.toISOString() ?? null,
        embeddedDataFields: result.changedEmbeddedDataFields,
      };
    }

    return successResponse(
      toV3SurveyInviteResource(result.invite, {
        withLink: true,
        now: new Date(),
        surveyLinkId: access.survey.surveyLinkId,
      }),
      {
        requestId: ctx.requestId,
        cache: "private, no-store",
      }
    );
  } catch (error) {
    return failed(error, "surveyInvites.update", ctx, { surveyId, inviteId });
  }
}

/** `POST /api/v3/surveys/{surveyId}/invites/{inviteId}/revoke` → 200 `{ data }`, also on a repeat. */
export async function revokeV3SurveyInvite({
  surveyId,
  inviteId,
  ...ctx
}: TOperationContext & { surveyId: string; inviteId: string }): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "write", ctx);
    if (access instanceof Response) return access;

    const result = await revokeSurveyInvite({ surveyId: access.survey.id, inviteId });
    if (!result.ok) {
      if (result.reason === "not_found") return problemForbidden(ctx.requestId, undefined, ctx.instance);
      return invalidState(result, ctx.requestId, ctx.instance);
    }

    if (!result.revoked) {
      // A repeated revoke changes nothing and writes no event.
      skipV3AuditLog(ctx.auditLog);
    } else if (ctx.auditLog) {
      ctx.auditLog.targetId = inviteId;
      ctx.auditLog.organizationId = access.organizationId;
      ctx.auditLog.newObject = { revokedAt: result.invite.revokedAt?.toISOString() ?? null };
    }

    return successResponse(
      toV3SurveyInviteResource(result.invite, {
        withLink: true,
        now: new Date(),
        surveyLinkId: access.survey.surveyLinkId,
      }),
      {
        requestId: ctx.requestId,
        cache: "private, no-store",
      }
    );
  } catch (error) {
    return failed(error, "surveyInvites.revoke", ctx, { surveyId, inviteId });
  }
}

/** `DELETE /api/v3/surveys/{surveyId}/invites/{inviteId}` → 204. */
export async function deleteV3SurveyInvite({
  surveyId,
  inviteId,
  ...ctx
}: TOperationContext & { surveyId: string; inviteId: string }): Promise<Response> {
  try {
    const access = await authorizeSurvey(surveyId, "write", ctx);
    if (access instanceof Response) return access;

    const result = await deleteSurveyInvite({ surveyId: access.survey.id, inviteId });
    if (!result.ok) {
      if (result.reason === "not_found") return problemForbidden(ctx.requestId, undefined, ctx.instance);
      return invalidState(result, ctx.requestId, ctx.instance);
    }

    if (ctx.auditLog) {
      ctx.auditLog.targetId = inviteId;
      ctx.auditLog.organizationId = access.organizationId;
      ctx.auditLog.oldObject = { id: inviteId, surveyId: access.survey.id };
    }

    return noContentResponse({ requestId: ctx.requestId });
  } catch (error) {
    return failed(error, "surveyInvites.delete", ctx, { surveyId, inviteId });
  }
}

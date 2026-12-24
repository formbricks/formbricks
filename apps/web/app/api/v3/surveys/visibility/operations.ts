import "server-only";
import { prisma } from "@formbricks/database";
import { isForeignKeyConstraintError, prismaErrorMetaIncludes } from "@formbricks/database/errors";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { queueV3AuditLog, skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  problemBadRequest,
  problemForbidden,
  problemProjectionPending,
  problemSurveyCollaboratorLimitReached,
  problemSurveyCollaboratorsRefused,
  problemSurveyVisibilityChanged,
  problemVisibilityBlocked,
  problemVisibilityChangeNotAllowed,
  problemVisibilityNotEnabled,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { can } from "@/lib/authorization";
import { lockSurveyVisibility, reconcileSurveyRelationships } from "@/lib/authzed/survey";
import { deleteLostSurveyCollaboratorsBeforeCommit } from "@/lib/authzed/survey-collaborators";
import { getPendingVisibility } from "@/lib/survey/visibility/policy";
import {
  type TLinkedCreative,
  toUnlinkedCreativeAuditEvents,
  unlinkSurveyCreatives,
} from "@/modules/ee/creatives/lib/linked-creatives";
import { MAX_SURVEY_COLLABORATORS } from "@/modules/survey/visibility/lib/constants";
import { getAuthorizedV3Survey } from "../authorization";
import { type TV3SurveyResourceVisibility, serializeV3SurveyVisibilityFields } from "../serializers";
import { type TSurveyVisibilityBlocker, findCreativeBlockers, findSurveyOutboundBlockers } from "./blockers";
import {
  type TRefusedCollaborator,
  type TSurveyCollaborator,
  applyCollaboratorsDiff,
  diffSurveyCollaborators,
  findRefusedCollaborators,
  getSurveyCollaborators,
  lockCollaboratorRoutes,
  toCollaboratorList,
  toStoredCollaborators,
} from "./collaborators";
import { getSurveyVisibilityImpact } from "./impact";
import {
  type TV3SurveyCollaboratorInput,
  type TV3SurveyVisibilityBody,
  ZV3SurveyVisibilityBody,
} from "./schemas";
import {
  type TVisibilityTransitionPlan,
  type TVisibilityTransitionRow,
  getAllowedVisibilityTargets,
  planVisibilityTransition,
} from "./transition";

/**
 * `GET` / `POST /api/v3/surveys/{surveyId}/visibility` (ENG-3282, contract §3).
 *
 * Both answer every caller who may not change the survey's visibility — unknown and foreign ids,
 * restricted surveys they cannot see, API keys, workspace members, team-level managers — with the one
 * shared 403 body, so nothing about the survey is probeable. `visibility_not_enabled` is a separate 403
 * because it depends only on the organization and the deployment, never on the survey.
 */

export type TVisibilityOperationParams = Readonly<{
  authentication: TV3Authentication;
  instance: string;
  requestId: string;
  surveyId: string;
}>;

type TVisibilityRow = TVisibilityTransitionRow &
  Readonly<{
    id: string;
    visibilityChangedAt: Date | null;
    visibilityChangedById: string | null;
    workspaceId: string;
  }>;

const visibilityRowSelect = {
  id: true,
  ownerId: true,
  visibility: true,
  visibilityChangedAt: true,
  visibilityChangedById: true,
  visibilityProjectedVersion: true,
  visibilityVersion: true,
  workspaceId: true,
} as const;

/** The row a change is planned on, read under the lock with the collaborators it may replace. */
const lockedRowSelect = {
  ...visibilityRowSelect,
  teamCollaborators: { select: { permission: true, teamId: true } },
  userCollaborators: { select: { permission: true, userId: true } },
} as const;

type TLockedVisibilityRow = TVisibilityRow & Parameters<typeof toCollaboratorList>[0];

const forbidden = (requestId: string, instance: string) =>
  problemForbidden(requestId, "You are not authorized to access this resource", instance);

type TAuthorizedVisibilityCaller =
  | Readonly<{ response: Response }>
  | Readonly<{
      organizationId: string;
      response: null;
      row: TVisibilityRow;
      userId: string;
      visibility: TV3SurveyResourceVisibility;
    }>;

/**
 * The shared gate: can see the survey, is a signed-in person, the feature is on, and holds
 * `survey.change_visibility`. The graph decides the last one even while a change is pending — who may
 * manage visibility does not depend on which value is in flight.
 */
export async function authorizeVisibilityCaller({
  authentication,
  instance,
  requestId,
  surveyId,
}: TVisibilityOperationParams): Promise<TAuthorizedVisibilityCaller> {
  const actor = getV3AuthorizationActor(authentication);
  // API keys never manage visibility (K-4) — refused before anything reveals whether the id exists.
  if (actor?.type !== "user") return { response: forbidden(requestId, instance) };

  const { survey, authResult, response, visibility } = await getAuthorizedV3Survey({
    access: "read",
    authentication,
    instance,
    requestId,
    surveyId,
  });
  if (response) return { response };

  if (!visibility.gates.ready || !visibility.gates.entitled) {
    return { response: problemVisibilityNotEnabled(requestId, instance) };
  }
  if (!(await can(actor, "survey.change_visibility", { type: "survey", id: survey.id }))) {
    return { response: forbidden(requestId, instance) };
  }

  return {
    organizationId: authResult.organizationId,
    response: null,
    row: {
      id: survey.id,
      ownerId: survey.ownerId,
      visibility: survey.visibility,
      visibilityChangedAt: survey.visibilityChangedAt,
      visibilityChangedById: survey.visibilityChangedById,
      visibilityProjectedVersion: survey.visibilityProjectedVersion,
      visibilityVersion: survey.visibilityVersion,
      workspaceId: survey.workspaceId,
    },
    userId: actor.id,
    visibility,
  };
}

/** Connections only matter while `restricted` is a possible target: not for a settled restricted survey. */
const findRelevantBlockers = (row: TVisibilityRow): Promise<TSurveyVisibilityBlocker[]> =>
  row.visibility === "restricted" && getPendingVisibility(row) === null
    ? Promise.resolve([])
    : findSurveyOutboundBlockers(row.id, row.workspaceId);

const toStateResult = (
  row: TVisibilityRow,
  callerId: string,
  visibility: TV3SurveyResourceVisibility,
  blockers: Awaited<ReturnType<typeof findRelevantBlockers>>,
  impact: Awaited<ReturnType<typeof getSurveyVisibilityImpact>>,
  collaborators: TSurveyCollaborator[]
) => ({
  id: row.id,
  ...serializeV3SurveyVisibilityFields(row, visibility.ownerName, visibility),
  // `access.via` reads `workspace` for everyone while the survey is visible, its owner included.
  callerIsOwner: row.ownerId === callerId,
  collaborators,
  blockers,
  impact,
  pending: getPendingVisibility(row),
  version: row.visibilityVersion,
  allowedTargets: getAllowedVisibilityTargets(row, blockers.length),
});

/** The `GET …/visibility` result; the MCP output schema is checked against it at compile time. */
export type TV3SurveyVisibilityStateResult = ReturnType<typeof toStateResult>;

export async function getV3SurveyVisibility(params: TVisibilityOperationParams): Promise<Response> {
  const log = logger.withContext({ requestId: params.requestId, surveyId: params.surveyId });

  try {
    const caller = await authorizeVisibilityCaller(params);
    if (caller.response) return caller.response;

    const { organizationId, row, userId, visibility } = caller;
    const [blockers, impact, collaborators] = await Promise.all([
      findRelevantBlockers(row),
      getSurveyVisibilityImpact(row, organizationId),
      getSurveyCollaborators(row, organizationId),
    ]);

    return successResponse(toStateResult(row, userId, visibility, blockers, impact, collaborators), {
      requestId: params.requestId,
      cache: "private, no-store",
    });
  } catch (error) {
    return mapV3ThrownError(error, {
      instance: params.instance,
      log,
      operation: "surveys.visibility.get",
      requestId: params.requestId,
    });
  }
}

/**
 * `previous` is the row as read under the lock, before this change: what the audit records as old.
 * `blockers` are the ones the plan was made with; `unlinkedCreatives` the archived creatives a
 * restriction unlinked. `collaborators` is `null` when the request left the list as it is, and
 * `hasCollaborators` says whether that list names anyone.
 */
type TStoredChange = Readonly<{
  blockers: TSurveyVisibilityBlocker[];
  collaborators: ReturnType<typeof planCollaboratorsChange>;
  hasCollaborators: boolean;
  plan: TVisibilityTransitionPlan;
  previous: TVisibilityRow;
  row: TVisibilityRow;
  unlinkedCreatives: TLinkedCreative[];
}>;

/** Nothing was stored: someone else saved first, or the list names someone who can't collaborate. */
type TRefusedChange =
  | Readonly<{ currentVersion: number; refusal: "version" }>
  | Readonly<{ refusal: "collaborators"; refused: TRefusedCollaborator[] }>;

/**
 * How long a save may run. Its first step can wait behind a projector that holds the survey's lock across
 * its SpiceDB calls (30 seconds at most, `lib/authzed/survey.ts`), and removing collaborators then makes
 * SpiceDB calls of its own before the commit.
 */
const VISIBILITY_SAVE_TRANSACTION = { maxWait: 10_000, timeout: 45_000 } as const;

/** What holds the survey visible, with the creatives re-read under the lock their own writes take. */
const readBlockersUnderLock = async (
  tx: Prisma.TransactionClient,
  { id, workspaceId }: TVisibilityRow,
  requested: TV3SurveyVisibilityBody["visibility"],
  beforeLock: TSurveyVisibilityBlocker[]
): Promise<TSurveyVisibilityBlocker[]> =>
  requested === "restricted"
    ? [
        ...beforeLock.filter(({ type }) => type !== "creative"),
        ...(await findCreativeBlockers(tx, id, workspaceId)),
      ]
    : beforeLock;

/** Take a new version, with the new visibility if there is one: another list alone leaves its history as it was. */
const writeNewVersion = (
  tx: Prisma.TransactionClient,
  surveyId: string,
  visibility: TV3SurveyVisibilityBody["visibility"] | null,
  userId: string
): Promise<number> =>
  visibility === null
    ? tx.$executeRaw`
        UPDATE "Survey" SET "visibilityVersion" = "visibilityVersion" + 1 WHERE id = ${surveyId}
      `
    : tx.$executeRaw`
        UPDATE "Survey"
        SET "visibility" = ${visibility}::"SurveyVisibility",
            "visibilityVersion" = "visibilityVersion" + 1,
            "visibilityChangedAt" = NOW(),
            "visibilityChangedById" = ${userId}
        WHERE id = ${surveyId}
      `;

/** The requested list against the stored one, or `null` when it is left out or already stored. */
const planCollaboratorsChange = (
  previous: TLockedVisibilityRow,
  requested: TV3SurveyCollaboratorInput[] | undefined
) => {
  if (!requested) return null;
  const from = toCollaboratorList(previous);
  const diff = diffSurveyCollaborators(from, requested);
  if (!diff) return null;
  const next = toStoredCollaborators(requested);
  return { diff, from, next, requested, to: toCollaboratorList(next) };
};

/**
 * Plan and store the change under the per-survey lock the projector also takes, so the version this
 * request writes can never be overtaken by projection work leased before it (Decision log #11).
 *
 * Raw SQL rather than a Prisma `update`: visibility is not survey content, so it must not bump
 * `updatedAt` — that would reorder every list and fail the next editor save's precondition with a 409.
 * The row is re-read under the lock: the plan is made against what is stored now, not what the
 * authorization read saw.
 *
 * Creatives: a creative write that links a survey takes this same lock and refuses a restricted one
 * (a pending change counts as restricted), so a restriction re-reads the creative blockers here, after
 * the lock, and the two can't interleave. A restriction also unlinks the survey's archived creatives,
 * which never block it.
 *
 * Collaborators (ADR-0117): the list is stored with the visibility or not at all, on top of the version the
 * caller read. Changing it takes a new version too, so an older projection can't bring back what it removed,
 * and lost access leaves SpiceDB before the commit. That comes last: nothing after it can fail but the commit.
 */
const storeVisibilityChange = (
  { id: surveyId, workspaceId }: TVisibilityRow,
  { collaborators: requestedList, expectedVersion, visibility: requested }: TV3SurveyVisibilityBody,
  blockersBeforeLock: TSurveyVisibilityBlocker[],
  userId: string
): Promise<TRefusedChange | TStoredChange> =>
  prisma.$transaction(async (tx) => {
    await lockSurveyVisibility(tx, surveyId);
    if (requestedList) await lockCollaboratorRoutes(tx, { id: surveyId, workspaceId }, requestedList);
    const previous: TLockedVisibilityRow = await tx.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: lockedRowSelect,
    });
    if (expectedVersion !== undefined && expectedVersion !== previous.visibilityVersion) {
      return { currentVersion: previous.visibilityVersion, refusal: "version" };
    }
    const blockers = await readBlockersUnderLock(tx, previous, requested, blockersBeforeLock);
    const plan = planVisibilityTransition({ blockerCount: blockers.length, requested, row: previous });
    const newVisibility = plan.kind === "change" || plan.kind === "cancel" ? plan.to : null;
    const list = plan.kind === "reject" ? null : planCollaboratorsChange(previous, requestedList);
    const { teamCollaborators, userCollaborators } = list?.next ?? previous;
    const hasCollaborators = teamCollaborators.length + userCollaborators.length > 0;
    if (newVisibility === null && !list) {
      return {
        blockers,
        collaborators: null,
        hasCollaborators,
        plan,
        previous,
        row: previous,
        unlinkedCreatives: [],
      };
    }
    if (list) {
      const refused = await findRefusedCollaborators(tx, previous, list.requested);
      if (refused.length > 0) return { refusal: "collaborators", refused };
    }

    await writeNewVersion(tx, surveyId, newVisibility, userId);
    if (list) await applyCollaboratorsDiff(tx, previous, list.diff);
    const unlinkedCreatives =
      newVisibility === "restricted"
        ? await unlinkSurveyCreatives(tx, { surveyId, workspaceId, include: "archived" })
        : [];
    const row = await tx.survey.findUniqueOrThrow({ where: { id: surveyId }, select: visibilityRowSelect });
    if (list) {
      await deleteLostSurveyCollaboratorsBeforeCommit(previous, { id: surveyId, workspaceId, ...list.next });
    }
    return { blockers, collaborators: list, hasCollaborators, plan, previous, row, unlinkedCreatives };
  }, VISIBILITY_SAVE_TRANSACTION);

/** A team or member that lost the workspace between the check and the insert: the database refused the row. */
const isCollaboratorAccessLost = (error: unknown): boolean =>
  isForeignKeyConstraintError(error) && prismaErrorMetaIncludes(error, "Collaborator");

const readVisibilityRow = (surveyId: string): Promise<TVisibilityRow> =>
  prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: visibilityRowSelect });

const serializeChangedBy = async (row: TVisibilityRow) => {
  if (!row.visibilityChangedById) return null;
  const user = await prisma.user.findUnique({
    where: { id: row.visibilityChangedById },
    select: { id: true, name: true },
  });
  return user ? { id: user.id, name: user.name, type: "user" as const } : null;
};

const toChangeResult = async (row: TVisibilityRow, visibility: TV3SurveyResourceVisibility) => ({
  id: row.id,
  ...serializeV3SurveyVisibilityFields(row, visibility.ownerName, visibility),
  version: row.visibilityVersion,
  pending: getPendingVisibility(row),
  changedAt: row.visibilityChangedAt?.toISOString() ?? null,
  changedBy: await serializeChangedBy(row),
});

/** The `POST …/visibility` result; the MCP output schema is checked against it at compile time. */
export type TV3SurveyVisibilityChangeResult = Awaited<ReturnType<typeof toChangeResult>>;

const exceedsCollaboratorLimit = (body: unknown): boolean =>
  typeof body === "object" &&
  body !== null &&
  "collaborators" in body &&
  Array.isArray(body.collaborators) &&
  body.collaborators.length > MAX_SURVEY_COLLABORATORS;

/** The validated body, or the problem to answer with. */
const parseVisibilityBody = (
  body: unknown,
  { instance, requestId }: TVisibilityOperationParams
): TV3SurveyVisibilityBody | Response => {
  // Before the schema, whose own bound would answer 400: too many is a limit to name, not a malformed body.
  if (exceedsCollaboratorLimit(body)) {
    return problemSurveyCollaboratorLimitReached(requestId, MAX_SURVEY_COLLABORATORS, instance);
  }
  const parsed = ZV3SurveyVisibilityBody.safeParse(body);
  if (parsed.success) return parsed.data;
  return problemBadRequest(requestId, "Invalid request body", {
    instance,
    invalid_params: parsed.error.issues.map((issue) => ({
      name: issue.path.join(".") || "body",
      reason: issue.message,
      ...(issue.code === "unrecognized_keys" ? { code: "unsupported_field" as const } : {}),
    })),
  });
};

const getRejectionCode = (plan: TStoredChange["plan"]) => (plan.kind === "reject" ? plan.code : undefined);

/** The problem for a change that was refused under the lock: nothing was stored. */
const toRefusalResponse = (
  change: TRefusedChange | TStoredChange,
  { instance, requestId }: TVisibilityOperationParams
): Response => {
  if ("refusal" in change) {
    return change.refusal === "version"
      ? problemSurveyVisibilityChanged(requestId, change.currentVersion, instance)
      : problemSurveyCollaboratorsRefused(requestId, change.refused, instance);
  }
  const { blockers, plan } = change;
  return plan.kind === "reject" && plan.status === 422
    ? problemVisibilityChangeNotAllowed(requestId, instance)
    : problemVisibilityBlocked(requestId, blockers, instance);
};

/**
 * Both sides come from the transaction. Before is the row read under the lock, not the authorization read: a
 * change that landed in between is the real previous state.
 */
const recordVisibilityChange = (
  auditLog: TV3AuditLog | undefined,
  { collaborators, plan, previous, row }: TStoredChange
): void => {
  // Asked again for what is stored already: only its delivery is retried.
  if (plan.kind === "retry" && !collaborators) {
    skipV3AuditLog(auditLog);
    return;
  }
  if (!auditLog) return;
  auditLog.oldObject = {
    version: previous.visibilityVersion,
    visibility: previous.visibility,
    ...(collaborators && { collaborators: collaborators.from }),
  };
  auditLog.newObject = {
    version: row.visibilityVersion,
    visibility: row.visibility,
    ...(collaborators && { collaborators: collaborators.to }),
  };
  // Stored and committed whatever the answer: a 503 for a grant still changed the survey.
  auditLog.status = "success";
};

/**
 * Whether a change that is still pending keeps someone waiting. A grant is only in effect once the graph holds
 * this exact version; until then the survey stays restricted and the caller is told so. A restriction is
 * enforced the moment it is stored, but the people it adds or gives Write have to wait for the graph. Repeating
 * a request can't tell whom the first one added, so there any collaborator counts.
 */
const isGrantOutstanding = (
  requested: TV3SurveyVisibilityBody["visibility"],
  { collaborators, hasCollaborators, plan }: TStoredChange
): boolean =>
  requested === "workspace" ||
  Boolean(collaborators?.diff.adds) ||
  (plan.kind === "retry" && hasCollaborators);

export async function changeV3SurveyVisibility(
  params: TVisibilityOperationParams & Readonly<{ auditLog?: TV3AuditLog; body: unknown }>
): Promise<Response> {
  const { auditLog, body, instance, requestId, surveyId } = params;
  const log = logger.withContext({ requestId, surveyId });

  try {
    const parsed = parseVisibilityBody(body, params);
    if (parsed instanceof Response) return parsed;

    const caller = await authorizeVisibilityCaller(params);
    if (caller.response) return caller.response;
    const { organizationId, userId, visibility } = caller;
    const requested = parsed.visibility;
    // Named as soon as the caller may act on the survey, so a refused change (409, 422) is audited
    // against it rather than an unknown organization and target.
    if (auditLog) {
      auditLog.organizationId = organizationId;
      auditLog.targetId = surveyId;
    }

    // Read outside the lock: attaching a connection does not take it. A race between a flip and an
    // attach is closed at dispatch instead, which skips a restricted survey whatever references it.
    // Creatives are the exception: linking one takes the lock, so they are re-read under it.
    const blockersBeforeLock = requested === "restricted" ? await findRelevantBlockers(caller.row) : [];
    const change = await storeVisibilityChange(caller.row, parsed, blockersBeforeLock, userId);
    if ("refusal" in change || change.plan.kind === "reject") {
      const refusal = toRefusalResponse(change, params);
      const code = "refusal" in change ? change.refusal : getRejectionCode(change.plan);
      log.warn({ code, statusCode: refusal.status }, "Survey visibility change refused");
      return refusal;
    }
    const { collaborators, plan, row: stored, unlinkedCreatives } = change;

    if (auditLog) {
      // Committed with the restriction: one event per unlinked creative, by the same caller.
      const events = toUnlinkedCreativeAuditEvents(auditLog, surveyId, unlinkedCreatives);
      await Promise.all(events.map((event) => queueV3AuditLog(event, requestId, log)));
    }

    if (plan.kind === "noop" && !collaborators) {
      // Nothing written, nothing audited; changedAt/changedBy still describe the last real change.
      skipV3AuditLog(auditLog);
      return successResponse(await toChangeResult(stored, visibility), {
        requestId,
        cache: "private, no-store",
      });
    }

    // The fast path. Never throws — a failed projection comes back as a result, and the outbox event
    // the UPDATE enqueued will finish it within the delivery window either way.
    const projection = await reconcileSurveyRelationships([surveyId]);
    const row = await readVisibilityRow(surveyId);
    const pending = getPendingVisibility(row);

    recordVisibilityChange(auditLog, change);

    if (pending !== null && isGrantOutstanding(requested, change)) {
      log.warn(
        { projection: projection.status, version: stored.visibilityVersion },
        "Survey visibility grant stored but not yet projected"
      );
      return problemProjectionPending(requestId, instance);
    }

    return successResponse(await toChangeResult(row, visibility), { requestId, cache: "private, no-store" });
  } catch (error) {
    if (isCollaboratorAccessLost(error)) {
      log.warn({ statusCode: 422 }, "A collaborator lost workspace access while the change was stored");
      return problemSurveyCollaboratorsRefused(requestId, [], instance);
    }
    return mapV3ThrownError(error, { instance, log, operation: "surveys.visibility.change", requestId });
  }
}

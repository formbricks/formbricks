import "server-only";
import { logger } from "@formbricks/logger";
import { queueV3AuditLog, skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { getV3SessionUserId } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  createdResponse,
  noContentResponse,
  problemBadRequest,
  problemForbidden,
  problemPopupHasLinkedCreatives,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TCreativeState } from "@/modules/ee/creatives/lib/creative";
import { CreativeInvalidError } from "@/modules/ee/creatives/lib/creative-errors";
import { NO_CHECKED_UPLOADS } from "@/modules/ee/creatives/lib/creative-references";
import {
  PopupLinkedCreativesError,
  toPausedCreativeAuditEvents,
  toUnlinkedPopupOpenerAuditEvents,
} from "@/modules/ee/creatives/lib/linked-creatives";
import { getPopupHeldSurveyId } from "@/modules/ee/creatives/lib/popup";
import { checkAddedPopupUploads } from "@/modules/ee/creatives/lib/popup-upload-type";
import { toCreativeState } from "@/modules/ee/creatives/lib/record";
import { type TCreativeRecord, findCreativeRecordsPage } from "@/modules/ee/creatives/lib/repository";
import {
  type TCreativeChange,
  archiveCreative,
  assertCreativeEditable,
  createCreative,
  deleteCreative,
  duplicateCreative,
  pauseSurveyCreatives,
  restoreCreative,
  updateCreative,
  withDefaultBrandKit,
} from "@/modules/ee/creatives/lib/service";
import { MAX_STATS_PAGES, buildCreativeStats, resolveStatsRange } from "@/modules/ee/creatives/lib/stats";
import {
  findCreativeDayDeviceCounts,
  findCreativePageCounts,
} from "@/modules/ee/creatives/lib/stats-repository";
import {
  applyCreativePatch,
  buildCreativeCreateState,
  validateCreativeState,
} from "@/modules/ee/creatives/lib/write-rules";
import { parseV3CreativesListQuery } from "./list-query";
import {
  type TCreativeOperationParams,
  type TOperationContext,
  assertCustomCssWrite,
  assertNewBrandKitUsable,
  auditChange,
  authorizeCreativeOperation,
  authorizeWorkspaceOperation,
  creativeLocation,
  loadAuthorizedCreative,
  mapWriteError,
  problemInvalidCreative,
  recordAudit,
} from "./operation-helpers";
import type {
  TV3CreateCreativeBody,
  TV3CreativeStatsQuery,
  TV3PatchCreativeBody,
  TV3PauseCreativesBody,
} from "./schemas";
import { serializeV3Creative } from "./serializers";

/**
 * The v3 creative operations (ENG-3993): the layer the `/api/v3/creatives` routes and the creative MCP
 * tools both call; what they share is in `operation-helpers.ts`. Each takes parsed input and the caller's authentication and returns a `Response`
 * (success, or RFC 9457 problem), so an MCP tool is a thin adapter over the same behaviour.
 *
 * Access goes through `authorizeWorkspaceOperation` / `authorizeCreativeOperation` only: the caller's
 * workspace permission first, then the instance's licence (ENG-6602). Writes validate the whole
 * resulting state with `validateCreativeState` (422 on a semantic problem) before the service checks the
 * references only the database can answer, inside the write's transaction.
 */

export async function listV3Creatives({
  searchParams,
  authentication,
  requestId,
  instance,
}: Omit<TOperationContext, "auditLog"> & { searchParams: URLSearchParams }): Promise<Response> {
  const log = logger.withContext({ requestId });

  try {
    const parsed = parseV3CreativesListQuery(searchParams);
    if (!parsed.ok) {
      log.warn({ statusCode: 400, invalidParams: parsed.invalidParams }, "Validation failed");
      return problemBadRequest(requestId, "Invalid query parameters", {
        invalid_params: parsed.invalidParams,
        instance,
      });
    }
    const { query } = parsed;

    const authorized = await authorizeWorkspaceOperation(query.workspaceId, "list", {
      authentication,
      requestId,
      instance,
    });
    if (authorized instanceof Response) return authorized;

    const now = new Date();
    const rows = await findCreativeRecordsPage({
      workspaceId: authorized.workspaceId,
      sortBy: query.sortBy,
      after: query.after,
      take: query.limit + 1,
      name: query.name,
      types: query.types,
      surveyId: query.surveyId,
      popupId: query.popupId,
      displayStatuses: query.displayStatuses,
      now,
    });
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);

    return successListResponse(
      page.map((record) => serializeV3Creative(record, now)),
      { limit: query.limit, nextCursor: rows.length > query.limit && last ? query.nextCursor(last) : null },
      { requestId }
    );
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "creatives.list" });
  }
}

export async function createV3Creative({
  body,
  authentication,
  requestId,
  instance,
  auditLog,
}: TOperationContext & { body: TV3CreateCreativeBody }): Promise<Response> {
  const log = logger.withContext({ requestId, workspaceId: body.workspaceId });

  try {
    const authorized = await authorizeWorkspaceOperation(body.workspaceId, "create", {
      authentication,
      requestId,
      instance,
    });
    if (authorized instanceof Response) return authorized;

    const now = new Date();
    const state = await withDefaultBrandKit(authorized.workspaceId, buildCreativeCreateState(body, now));
    const problems = validateCreativeState(state);
    if (problems.length > 0) {
      log.warn({ statusCode: 422, invalidParams: problems }, "Creative failed validation");
      return problemInvalidCreative(requestId, instance, problems);
    }
    await assertCustomCssWrite(null, state, authorized.organizationId, authentication);
    if (state.type === "popup") {
      await assertNewBrandKitUsable(authentication, authorized.workspaceId, state.styling.brandKitId, null);
    }

    // A Pop-up's new files are read before the transaction, so storage is never waited on inside it.
    const checkedUploads = await checkAddedPopupUploads(state, null, authorized.workspaceId);
    const record = await createCreative({
      workspaceId: authorized.workspaceId,
      createdBy: getV3SessionUserId(authentication),
      state,
      checkedUploads,
    });
    const resource = serializeV3Creative(record, now);
    recordAudit(auditLog, authorized.organizationId, record.id, { newObject: resource });

    return createdResponse(resource, {
      location: creativeLocation(record.id),
      requestId,
    });
  } catch (error) {
    return mapWriteError(error, { log, requestId, instance, operation: "creatives.create" });
  }
}

export async function getV3Creative(params: Omit<TCreativeOperationParams, "auditLog">): Promise<Response> {
  const { creativeId, requestId, instance } = params;
  const log = logger.withContext({ requestId, creativeId });

  try {
    const loaded = await loadAuthorizedCreative(params, "get");
    if ("response" in loaded) return loaded.response;

    return successResponse(serializeV3Creative(loaded.record, new Date()), { requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "creatives.get" });
  }
}

/** The survey a patch may link: its Destination survey, or the survey a Pop-up's Survey item names. */
const getSurveyIdToLink = (changes: Omit<TV3PatchCreativeBody, "expectedUpdatedAt">): string | null => {
  if (changes.destination?.type === "survey") return changes.destination.surveyId;
  return changes.content && "sections" in changes.content ? getPopupHeldSurveyId(changes.content) : null;
};

/**
 * Reads the files a patch adds to a Pop-up, against the creative as loaded, before the write's
 * transaction (`checkAddedPopupUploads`). A patch the write will refuse anyway, as planned from the
 * creative as loaded (invalid, or on an archived creative), reads nothing.
 */
const checkPatchUploads = async (
  record: TCreativeRecord,
  changes: Omit<TV3PatchCreativeBody, "expectedUpdatedAt">,
  now: Date
) => {
  const loaded = toCreativeState(record);
  const planned = applyCreativePatch(loaded, changes, now);
  const isRefused =
    !planned.ok || record.archivedAt !== null || validateCreativeState(planned.state, loaded).length > 0;
  const checked = isRefused
    ? NO_CHECKED_UPLOADS
    : await checkAddedPopupUploads(planned.state, loaded, record.workspaceId);
  return { ...checked, readAgainstUpdatedAt: record.updatedAt };
};

export async function patchV3Creative(
  params: TCreativeOperationParams & { body: TV3PatchCreativeBody }
): Promise<Response> {
  const { creativeId, body, requestId, instance, auditLog } = params;
  const log = logger.withContext({ requestId, creativeId });

  try {
    const loaded = await loadAuthorizedCreative(params, "update");
    if ("response" in loaded) return loaded.response;
    const { record, organizationId } = loaded;

    const now = new Date();
    const { expectedUpdatedAt, ...changes } = body;
    const precondition = expectedUpdatedAt === undefined ? undefined : new Date(expectedUpdatedAt);
    // An empty patch changes nothing, `updatedAt` included; its precondition and the archive still apply.
    if (Object.keys(changes).length === 0) {
      assertCreativeEditable(record, precondition);
      return successResponse(serializeV3Creative(record, now), { requestId });
    }

    // A kit the patch names is checked against the stored one: the write then plans from the row as
    // stored, and a kit it leaves out stays as it is.
    const requestedBrandKitId =
      record.type === "popup" && changes.styling && "width" in changes.styling
        ? changes.styling.brandKitId
        : undefined;
    await assertNewBrandKitUsable(
      params.authentication,
      record.workspaceId,
      requestedBrandKitId,
      record.brandKitId
    );

    // Planned inside the write, from the creative as stored then (see `updateCreative`).
    const plan = async (previous: TCreativeState): Promise<TCreativeState> => {
      const planned = applyCreativePatch(previous, changes, now);
      const problems = planned.ok ? validateCreativeState(planned.state, previous) : planned.invalidParams;
      if (!planned.ok || problems.length > 0) throw new CreativeInvalidError(problems);
      await assertCustomCssWrite(previous, planned.state, organizationId, params.authentication);
      return planned.state;
    };
    const change = await updateCreative({
      creativeId: record.id,
      workspaceId: record.workspaceId,
      expectedUpdatedAt: precondition,
      surveyIdToLink: getSurveyIdToLink(changes),
      popupIdToLink: changes.destination?.type === "popup" ? changes.destination.popupId : null,
      plan,
      checkedUploads: await checkPatchUploads(record, changes, now),
    });

    return successResponse(auditChange(auditLog, organizationId, change, now), { requestId });
  } catch (error) {
    return mapWriteError(error, { log, requestId, instance, operation: "creatives.patch" });
  }
}

export async function deleteV3Creative(params: TCreativeOperationParams): Promise<Response> {
  const { creativeId, requestId, instance, auditLog } = params;
  const log = logger.withContext({ requestId, creativeId });

  try {
    const loaded = await loadAuthorizedCreative(params, "delete");
    if ("response" in loaded) return loaded.response;
    const { record, organizationId } = loaded;

    recordAudit(auditLog, organizationId, record.id, { oldObject: serializeV3Creative(record, new Date()) });
    const unlinked = await deleteCreative(record.id, record.workspaceId, record.type);
    if (auditLog && unlinked.length > 0) {
      const actor = { ...auditLog, organizationId };
      const events = toUnlinkedPopupOpenerAuditEvents(actor, record.id, unlinked);
      await Promise.all(events.map((event) => queueV3AuditLog(event, requestId, log)));
    }

    return noContentResponse({ requestId });
  } catch (error) {
    if (error instanceof PopupLinkedCreativesError) {
      log.warn(
        { statusCode: 409, creativeIds: error.creatives.map(({ id }) => id) },
        "Pop-up delete refused: creatives open it"
      );
      return problemPopupHasLinkedCreatives(requestId, error.creatives, instance);
    }
    return mapV3ThrownError(error, { log, requestId, instance, operation: "creatives.delete" });
  }
}

/**
 * Pauses every In progress creative a survey opens, in one request: keeping a resumed survey's creatives
 * paused must work for any number of them, and one PATCH each would run into the 100 requests a minute
 * the API allows. Access is pausing one creative's: `readWrite` on the workspace, then the licence's
 * an `update`. The workspace is supplied, as for a create, and the survey is looked up
 * within it, so an unknown survey or one in another workspace answers the same 403 as an unknown id.
 *
 * Audited like the survey-side unlinks: one entry per paused creative, by the same caller, and none for
 * the request itself, which has no one target.
 */
export async function pauseV3SurveyCreatives({
  body,
  authentication,
  requestId,
  instance,
  auditLog,
}: TOperationContext & { body: TV3PauseCreativesBody }): Promise<Response> {
  const log = logger.withContext({ requestId, workspaceId: body.workspaceId, surveyId: body.surveyId });

  try {
    const authorized = await authorizeWorkspaceOperation(body.workspaceId, "update", {
      authentication,
      requestId,
      instance,
    });
    if (authorized instanceof Response) return authorized;

    const creativeIds = await pauseSurveyCreatives(body.surveyId, authorized.workspaceId, new Date());
    if (!creativeIds) {
      log.warn({ statusCode: 403 }, "Survey not found in the workspace");
      return problemForbidden(requestId, "You are not authorized to access this resource", instance);
    }

    if (auditLog) {
      const actor = { ...auditLog, organizationId: authorized.organizationId };
      const events = toPausedCreativeAuditEvents(actor, creativeIds);
      await Promise.all(events.map((event) => queueV3AuditLog(event, requestId, log)));
      skipV3AuditLog(auditLog);
    }

    return successResponse({ paused: creativeIds.length, creativeIds }, { requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "creatives.pause" });
  }
}

/** Archive and restore: authorize, run the lifecycle change, audit before and after, return the resource. */
const runLifecycleOperation = async (
  params: TCreativeOperationParams,
  operation: "archive" | "restore",
  mutate: (record: TCreativeRecord, now: Date) => Promise<TCreativeChange>
): Promise<Response> => {
  const { creativeId, requestId, instance, auditLog } = params;
  const log = logger.withContext({ requestId, creativeId });

  try {
    const loaded = await loadAuthorizedCreative(params, operation);
    if ("response" in loaded) return loaded.response;
    const { record, organizationId } = loaded;

    const now = new Date();
    const change = await mutate(record, now);
    return successResponse(auditChange(auditLog, organizationId, change, now), { requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: `creatives.${operation}` });
  }
};

// Each reads the creative again under its row lock: `record` only names it (and the survey to lock).
export const archiveV3Creative = (params: TCreativeOperationParams): Promise<Response> =>
  runLifecycleOperation(params, "archive", (record, now) =>
    archiveCreative(record.id, record.workspaceId, now)
  );

export const restoreV3Creative = (params: TCreativeOperationParams): Promise<Response> =>
  runLifecycleOperation(params, "restore", (record) =>
    restoreCreative(record.id, record.workspaceId, record.surveyId, record.popupId)
  );

export async function duplicateV3Creative(params: TCreativeOperationParams): Promise<Response> {
  const { creativeId, authentication, requestId, instance, auditLog } = params;
  const log = logger.withContext({ requestId, creativeId });

  try {
    const loaded = await loadAuthorizedCreative(params, "duplicate");
    if ("response" in loaded) return loaded.response;
    const { record, organizationId } = loaded;

    const copy = await duplicateCreative({ record, createdBy: getV3SessionUserId(authentication) });
    const resource = serializeV3Creative(copy, new Date());
    recordAudit(auditLog, organizationId, copy.id, { newObject: resource });

    return createdResponse(resource, {
      location: creativeLocation(copy.id),
      requestId,
    });
  } catch (error) {
    return mapWriteError(error, { log, requestId, instance, operation: "creatives.duplicate" });
  }
}

/**
 * A creative's Impressions and Clicks per UTC day, from the rollups the counter flush writes
 * (ENG-4000). Read access, like `getV3Creative`; archived creatives keep their counts.
 */
export async function getV3CreativeStats(
  params: Omit<TCreativeOperationParams, "auditLog"> & { query: TV3CreativeStatsQuery }
): Promise<Response> {
  const { creativeId, query, authentication, requestId, instance } = params;
  const log = logger.withContext({ requestId, creativeId });

  try {
    const authorized = await authorizeCreativeOperation(creativeId, "stats", {
      authentication,
      requestId,
      instance,
    });
    if (authorized instanceof Response) return authorized;

    const resolved = resolveStatsRange(query, new Date());
    if (!resolved.ok) {
      return problemBadRequest(requestId, "Invalid query parameters", {
        invalid_params: [resolved.invalidParam],
        instance,
      });
    }

    const { range } = resolved;
    const groupBy = query.groupBy ?? null;
    const { workspaceId } = authorized;
    const [dayDeviceCounts, pageCounts] = await Promise.all([
      findCreativeDayDeviceCounts(creativeId, workspaceId, range.from, range.to),
      groupBy === "page"
        ? findCreativePageCounts(creativeId, workspaceId, range.from, range.to, MAX_STATS_PAGES)
        : [],
    ]);

    return successResponse(buildCreativeStats({ creativeId, range, groupBy, dayDeviceCounts, pageCounts }), {
      requestId,
    });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "creatives.stats" });
  }
}

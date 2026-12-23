import "server-only";
import { performance } from "node:perf_hooks";
import { cache as reactCache } from "react";
import { logger } from "@formbricks/logger";
import { getAuthzedClient } from "@/lib/authzed/client";
import { AUTHZED_MAX_BULK_CHECK_ITEMS } from "@/lib/authzed/constants";
import { assertAuthzedProjectionFreshness } from "@/lib/authzed/outbox-freshness";
import { MCP_REACH_PERMISSION } from "@/lib/authzed/relationship-map";
import { isSurveyVisibilityReady } from "@/lib/authzed/scope-readiness";
import {
  getAuthorizationSurface,
  getMcpGrantForActor,
  recordAuthorizationCheckIssued,
  recordMcpReachConfirmed,
  recordMcpReachDenied,
} from "./context";
import type { TAuthorizationAction, TAuthorizationActor } from "./contract";
import { isMcpReachMissingFromSchema, toMcpGrantSubject } from "./mcp-reach";
import { recordAuthorizationDecision } from "./metrics";
import { getSpicedbObjectType } from "./object-type";
import { normalizeAuthorizationOperationalError } from "./operational-error";
import { isPermissionMissingFromSchema } from "./schema-drift";

/** `dashboard` (ADR-0060): the dashboards the actor reads, a Dashboard Viewer's team limits applied. */
type TCurrentListResource = "dashboard" | "organization" | "workspace";
/**
 * `dashboard_read` lists the workspaces whose dashboards the actor reads, a Dashboard viewer's included.
 * `manage` is for workspaces only: a v3 contact directory create checks it on each workspace it links.
 */
type TCurrentListPermission = "read" | "write" | "manage" | "dashboard_read";

const lookupAuthorizationResourceIds = reactCache(
  async (
    actorType: TAuthorizationActor["type"],
    actorId: string,
    resourceType: TCurrentListResource,
    permission: TCurrentListPermission
  ): Promise<ReadonlyArray<string>> => {
    recordAuthorizationCheckIssued();
    const startedAt = performance.now();
    const action = `${resourceType}.${permission}` as TAuthorizationAction;
    const metric = {
      action,
      actorType,
      resourceType,
      surface: getAuthorizationSurface(),
    } as const;

    try {
      await assertAuthzedProjectionFreshness();

      const result = await getAuthzedClient().lookupResources({
        permission,
        resourceType: getSpicedbObjectType(resourceType),
        subject: {
          objectId: actorId,
          objectType: getSpicedbObjectType(actorType),
        },
      });

      recordAuthorizationDecision({
        ...metric,
        durationMs: performance.now() - startedAt,
        // For a list operation, an empty authorized set is the aggregate equivalent of a deny.
        outcome: result.resourceIds.length > 0 ? "allow" : "deny",
      });
      return result.resourceIds;
    } catch (error) {
      // On the previous release's schema a permission this release adds does not exist yet: nothing is
      // listed, as a check of it is denied (see `isPermissionMissingFromSchema`).
      if (isPermissionMissingFromSchema(error, permission)) {
        logger.warn(
          { permission, resourceType },
          "AuthZed schema lacks a permission this release adds; listing nothing until the schema is applied"
        );
        recordAuthorizationDecision({
          ...metric,
          durationMs: performance.now() - startedAt,
          outcome: "deny",
        });
        return [];
      }
      const normalized = normalizeAuthorizationOperationalError(error, "authorization_list");
      recordAuthorizationDecision({
        ...metric,
        durationMs: performance.now() - startedAt,
        errorCode: normalized.code,
        outcome: "operational_error",
      });
      throw normalized;
    }
  }
);

/**
 * The organizations or workspaces an MCP grant reaches (ENG-7153, ADR-0042): one `LookupResources` of
 * `mcp_reach` with the grant as subject. Cached per request like the actor's own lookup.
 */
const lookupMcpGrantReachIds = reactCache(
  async (grantId: string, resourceType: TCurrentListResource): Promise<ReadonlySet<string>> => {
    try {
      const result = await getAuthzedClient().lookupResources({
        permission: MCP_REACH_PERMISSION,
        resourceType: getSpicedbObjectType(resourceType),
        subject: toMcpGrantSubject(grantId),
      });
      return new Set(result.resourceIds);
    } catch (error) {
      // On the previous release's schema nothing is reached, exactly as a check of it is denied.
      if (isMcpReachMissingFromSchema(error)) return new Set();
      throw normalizeAuthorizationOperationalError(error, "authorization_list");
    }
  }
);

/**
 * Of the ids `actor` holds, those the request's MCP grant also reaches. A no-op without a grant that
 * limits organization & workspace access, so every other caller lists exactly as before. Two lookups
 * whatever the count, never one per id.
 */
const withinMcpGrant = async (
  actor: TAuthorizationActor,
  resourceType: TCurrentListResource,
  ids: Promise<ReadonlyArray<string>>
): Promise<ReadonlyArray<string>> => {
  const grant = getMcpGrantForActor(actor);
  if (!grant) return ids;
  const [held, reached] = await Promise.all([ids, lookupMcpGrantReachIds(grant.id, resourceType)]);
  const within = held.filter((id) => reached.has(id));
  if (within.length < held.length) recordMcpReachDenied();
  return within;
};

export const lookupAuthorizedOrganizationIds = (actor: TAuthorizationActor): Promise<ReadonlyArray<string>> =>
  withinMcpGrant(
    actor,
    "organization",
    lookupAuthorizationResourceIds(actor.type, actor.id, "organization", "read")
  );

export const lookupAuthorizedWorkspaceIds = (
  actor: TAuthorizationActor,
  permission: TCurrentListPermission = "read"
): Promise<ReadonlyArray<string>> =>
  withinMcpGrant(
    actor,
    "workspace",
    lookupAuthorizationResourceIds(actor.type, actor.id, "workspace", permission)
  );

/**
 * Of `candidateIds` (a contact directory's linked workspaces, ADR 0096), those `actor` holds `permission`
 * on, an MCP grant's reach applied, in candidate order. The same two lookups as
 * {@link lookupAuthorizedWorkspaceIds}, run alongside the query that reads the candidates.
 *
 * Under a grant it reports the reach of this one decision, not of the whole list: a reached candidate
 * confirms it, and held candidates none of which the grant reaches are a denial. A held workspace outside
 * the candidates says nothing about the call, so a refusal given after the reach was confirmed (the
 * Contacts plan) reaches the agent unchanged instead of turning into not found.
 */
export const lookupAuthorizedWorkspaceIdsAmong = async (
  actor: TAuthorizationActor,
  permission: TCurrentListPermission,
  candidateIds: Promise<ReadonlyArray<string>>
): Promise<string[]> => {
  const heldIds = lookupAuthorizationResourceIds(actor.type, actor.id, "workspace", permission);
  const grant = getMcpGrantForActor(actor);
  const [candidates, held, reached] = await Promise.all([
    candidateIds,
    heldIds,
    grant ? lookupMcpGrantReachIds(grant.id, "workspace") : null,
  ]);
  const heldSet = new Set(held);
  const heldCandidates = candidates.filter((id) => heldSet.has(id));
  if (!reached) return heldCandidates;

  const within = heldCandidates.filter((id) => reached.has(id));
  if (within.length > 0) recordMcpReachConfirmed();
  else if (heldCandidates.length > 0) recordMcpReachDenied();
  return within;
};

/**
 * ADR-0060: every dashboard `actor` can open, across all workspaces — `LookupResources` of
 * `dashboard#read`, so a Dashboard Viewer's team dashboard limits apply. Only projected dashboards are
 * listed: a dashboard created a moment ago appears once the outbox has delivered it. Callers intersect
 * the result with the dashboards PostgreSQL holds for the workspace they list.
 */
export const lookupReadableDashboardIds = (actor: TAuthorizationActor): Promise<ReadonlyArray<string>> =>
  withinMcpGrant(
    actor,
    "dashboard",
    lookupAuthorizationResourceIds(actor.type, actor.id, "dashboard", "read")
  );

/**
 * Of the grant's reach, the pages it reaches: `dashboard_page#mcp_reach`, the reach of the page's
 * dashboard's workspace. `null` when no grant limits the request.
 */
const filterPagesWithinMcpGrant = async (
  actor: TAuthorizationActor,
  pageIds: ReadonlyArray<string>,
  resourceType: "dashboard" | "dashboard_page" = "dashboard_page"
): Promise<ReadonlySet<string> | null> => {
  const grant = getMcpGrantForActor(actor);
  if (!grant) return null;
  try {
    return await getAuthzedClient().checkBulkPermissions({
      permission: MCP_REACH_PERMISSION,
      resourceIds: pageIds,
      resourceType,
      subject: toMcpGrantSubject(grant.id),
    });
  } catch (error) {
    if (isMcpReachMissingFromSchema(error)) return new Set();
    throw error;
  }
};

/**
 * ADR-0060: of `pageIds`, the dashboard pages `actor` can open — `CheckBulkPermissions` of
 * `dashboard_page#read` in batches of at most `AUTHZED_MAX_BULK_CHECK_ITEMS`, so a page's team limit
 * applies to a Dashboard Viewer. Unprojected pages are denied (fail closed).
 */
export const filterReadableDashboardPageIds = (
  actor: TAuthorizationActor,
  pageIds: ReadonlyArray<string>
): Promise<ReadonlySet<string>> => filterReadableDashboardNodeIds(actor, pageIds, "dashboardPage");

/**
 * Of `dashboardIds`, the dashboards `actor` can open: `dashboard#read` in bounded bulk checks, like the
 * pages. For a list that walks candidates page by page instead of looking up every readable dashboard.
 */
export const filterReadableDashboardIds = (
  actor: TAuthorizationActor,
  dashboardIds: ReadonlyArray<string>
): Promise<ReadonlySet<string>> => filterReadableDashboardNodeIds(actor, dashboardIds, "dashboard");

const filterReadableDashboardNodeIds = async (
  actor: TAuthorizationActor,
  nodeIds: ReadonlyArray<string>,
  kind: "dashboard" | "dashboardPage"
): Promise<ReadonlySet<string>> => {
  const ids = [...new Set(nodeIds)];
  if (ids.length === 0) return new Set();

  recordAuthorizationCheckIssued();
  const startedAt = performance.now();
  const metric = {
    action: `${kind}.read`,
    actorType: actor.type,
    resourceType: kind,
    surface: getAuthorizationSurface(),
  } as const;

  try {
    await assertAuthzedProjectionFreshness();
    const allowed = new Set<string>();
    for (let start = 0; start < ids.length; start += AUTHZED_MAX_BULK_CHECK_ITEMS) {
      const batch = ids.slice(start, start + AUTHZED_MAX_BULK_CHECK_ITEMS);
      // Bounded batches, one round trip each, in order.
      const [readable, reached] = await Promise.all([
        // NOSONAR
        getAuthzedClient().checkBulkPermissions({
          permission: "read",
          resourceIds: batch,
          resourceType: getSpicedbObjectType(kind),
          subject: { objectId: actor.id, objectType: getSpicedbObjectType(actor.type) },
        }),
        filterPagesWithinMcpGrant(actor, batch, kind === "dashboard" ? "dashboard" : "dashboard_page"),
      ]);
      for (const id of readable) {
        if (reached === null || reached.has(id)) allowed.add(id);
      }
      if (reached !== null && [...readable].some((id) => !reached.has(id))) recordMcpReachDenied();
    }
    recordAuthorizationDecision({
      ...metric,
      durationMs: performance.now() - startedAt,
      outcome: allowed.size > 0 ? "allow" : "deny",
    });
    return allowed;
  } catch (error) {
    const normalized = normalizeAuthorizationOperationalError(error, "authorization_list");
    recordAuthorizationDecision({
      ...metric,
      durationMs: performance.now() - startedAt,
      errorCode: normalized.code,
      outcome: "operational_error",
    });
    throw normalized;
  }
};

const SURVEY_BULK_PERMISSIONS = { "survey.read": "read_v2", "survey.write": "write_v2" } as const;

/**
 * ENG-3282: of the survey IDs a list page is about to return, the ones the graph also lets `actor`
 * read — one `CheckBulkPermissions` call per page. Defence in depth behind the SQL visibility
 * predicate, never a replacement for it: filtering here alone would break `limit` and the counts.
 */
export const filterReadableSurveyIds = async (
  actor: TAuthorizationActor,
  surveyIds: ReadonlyArray<string>
): Promise<ReadonlySet<string>> =>
  // Callers already applied workspace authorization and the stored SQL visibility predicate.
  (await isSurveyVisibilityReady()) ? filterSurveyIds(actor, "survey.read", surveyIds) : new Set(surveyIds);

/**
 * Of the surveys a list page shares with `actor`, the ones they may change: a rendering hint (ENG-8433).
 * None while the graph isn't ready: the page only established that they may read them.
 */
export const filterWritableSurveyIds = async (
  actor: TAuthorizationActor,
  surveyIds: ReadonlyArray<string>
): Promise<ReadonlySet<string>> =>
  (await isSurveyVisibilityReady()) ? filterSurveyIds(actor, "survey.write", surveyIds) : new Set();

const filterSurveyIds = async (
  actor: TAuthorizationActor,
  action: keyof typeof SURVEY_BULK_PERMISSIONS,
  surveyIds: ReadonlyArray<string>
): Promise<ReadonlySet<string>> => {
  if (surveyIds.length === 0) return new Set();
  recordAuthorizationCheckIssued();
  const startedAt = performance.now();
  const metric = {
    action,
    actorType: actor.type,
    resourceType: "survey",
    surface: getAuthorizationSurface(),
  } as const;

  try {
    await assertAuthzedProjectionFreshness();
    const allowed = await getAuthzedClient().checkBulkPermissions({
      permission: SURVEY_BULK_PERMISSIONS[action],
      resourceIds: surveyIds,
      resourceType: getSpicedbObjectType("survey"),
      subject: { objectId: actor.id, objectType: getSpicedbObjectType(actor.type) },
    });
    recordAuthorizationDecision({
      ...metric,
      durationMs: performance.now() - startedAt,
      outcome: allowed.size > 0 ? "allow" : "deny",
    });
    return allowed;
  } catch (error) {
    const normalized = normalizeAuthorizationOperationalError(error, "authorization_list");
    recordAuthorizationDecision({
      ...metric,
      durationMs: performance.now() - startedAt,
      errorCode: normalized.code,
      outcome: "operational_error",
    });
    throw normalized;
  }
};

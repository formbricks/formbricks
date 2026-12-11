import "server-only";
import { prisma } from "@formbricks/database";
import { reconcileApiKeyRelationships } from "./api-key";
import { reconcileBrandKitRelationships } from "./brand-kit";
import { AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES } from "./constants";
import { reconcileDashboardRelationships } from "./dashboard";
import { readDashboardIdsSelectedByGrants } from "./dashboard-source";
import { reconcileFeedbackDirectoryRelationships } from "./feedback-directory";
import { reconcileKnowledgeGraphRelationships } from "./knowledge-graph";
import { reconcileKnowledgeGraphApiKeyRelationships } from "./knowledge-graph-api-key";
import { reconcileKnowledgeGraphMcpRelationships } from "./knowledge-graph-mcp";
import { reconcileMcpGrantRelationships } from "./mcp-grant";
import {
  deleteOrganizationRelationships,
  deleteUserOrganizationRelationships,
  reconcileOrganizationMemberships,
} from "./organization-membership";
import type { TAuthzedOutboxEvent, TAuthzedOutboxTargetType } from "./outbox-types";
import type { TAuthzedProjectionResult } from "./projection";
import { runChunked } from "./projection-chunks";
import { reconcileSurveyRelationships } from "./survey";
import { deleteUserTeamRelationships, reconcileTeamWorkspaceRelationships } from "./team-workspace";

export type TGroupedEvents = ReadonlyMap<TAuthzedOutboxTargetType, ReadonlyArray<TAuthzedOutboxEvent>>;

const byType = (
  events: ReadonlyArray<TAuthzedOutboxEvent>,
  targetType: TAuthzedOutboxTargetType
): ReadonlyArray<TAuthzedOutboxEvent> => events.filter((event) => event.targetType === targetType);

const secondaryTargets = (
  events: ReadonlyArray<TAuthzedOutboxEvent>
): ReadonlyArray<Readonly<{ primaryId: string; secondaryId: string }>> =>
  events.flatMap((event) =>
    event.secondaryId ? [{ primaryId: event.primaryId, secondaryId: event.secondaryId }] : []
  );

const PROJECTED_WITHOUT_WORK: TAuthzedProjectionResult = { passes: 0, status: "projected" };

/**
 * Hand targets to a reconciler in bounded chunks.
 *
 * A claimed batch is bounded, but the targets it expands into are not — one `user` event can carry an
 * unbounded number of memberships, and every list becomes its own `OR` clause in the reconciler's
 * snapshot query. `runChunked` returns `null` when every list was empty, which here means the group
 * had nothing to project rather than that it failed.
 */
const runChunkedProjection = async <TTargets extends Readonly<Record<string, ReadonlyArray<unknown>>>>(
  reconcile: (targets: TTargets) => Promise<TAuthzedProjectionResult>,
  targets: TTargets
): Promise<TAuthzedProjectionResult> => (await runChunked(reconcile, targets)) ?? PROJECTED_WITHOUT_WORK;

/**
 * Run per-subject projections with a bounded fan-out, stopping at the first that does not project.
 *
 * Used only for deletes, which address a whole subject through a relationship filter and so cannot be
 * packed into a shared write the way reconciler updates are. `runBestEffortProjection` never throws,
 * so `Promise.all` cannot reject here.
 */
const runBoundedConcurrently = async (
  operations: ReadonlyArray<() => Promise<TAuthzedProjectionResult>>
): Promise<TAuthzedProjectionResult> => {
  for (let start = 0; start < operations.length; start += AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES) {
    const results = await Promise.all(
      operations.slice(start, start + AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES).map((run) => run())
    );
    const failure = results.find((result) => result.status !== "projected");
    if (failure) return failure;
  }
  return PROJECTED_WITHOUT_WORK;
};

/**
 * Reconcile every named user in one pass.
 *
 * One `findMany` for the whole group rather than a `findUnique` per event: the delivery job runs on a
 * five-second cadence, and a claimed batch can carry two hundred user events. A user missing from the
 * result is treated exactly as an inactive one — `findMany` omits rows that a per-id `findUnique`
 * would have returned as `null`, and both mean there is no active user left to hold relationships.
 */
const reconcileUsers = async (
  events: ReadonlyArray<TAuthzedOutboxEvent>
): Promise<TAuthzedProjectionResult> => {
  const userIds = [...new Set(events.map(({ primaryId }) => primaryId))];
  if (userIds.length === 0) return PROJECTED_WITHOUT_WORK;

  const users = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: {
      id: true,
      isActive: true,
      memberships: { select: { organizationId: true } },
      teamUsers: { select: { teamId: true } },
    },
  });

  const active = users.filter(({ isActive }) => isActive);
  const activeIds = new Set(active.map(({ id }) => id));

  const removal = await runBoundedConcurrently(
    userIds
      .filter((userId) => !activeIds.has(userId))
      .flatMap((userId) => [
        () => deleteUserOrganizationRelationships(userId),
        () => deleteUserTeamRelationships(userId),
      ])
  );
  if (removal.status !== "projected") return removal;

  const memberships = await runChunkedProjection(reconcileOrganizationMemberships, {
    memberships: active.flatMap((user) =>
      user.memberships.map(({ organizationId }) => ({ organizationId, userId: user.id }))
    ),
  });
  if (memberships.status !== "projected") return memberships;

  return runChunkedProjection(reconcileTeamWorkspaceRelationships, {
    teamMemberships: active.flatMap((user) =>
      user.teamUsers.map(({ teamId }) => ({ teamId, userId: user.id }))
    ),
  });
};

/** Organization events are inserts and deletes only; a row that is gone must lose its relationships. */
const reconcileOrganizations = async (
  events: ReadonlyArray<TAuthzedOutboxEvent>
): Promise<TAuthzedProjectionResult> => {
  const organizationIds = [...new Set(events.map(({ primaryId }) => primaryId))];
  if (organizationIds.length === 0) return PROJECTED_WITHOUT_WORK;

  const existing = new Set(
    (
      await prisma.organization.findMany({
        where: { id: { in: organizationIds } },
        select: { id: true },
      })
    ).map(({ id }) => id)
  );

  return runBoundedConcurrently(
    organizationIds
      .filter((organizationId) => !existing.has(organizationId))
      .map((organizationId) => () => deleteOrganizationRelationships(organizationId))
  );
};

/**
 * Team, workspace and grant events, then the dashboards a `WorkspaceTeam` change can move (ADR-0060): a
 * dashboard's `selected_by_team` edge is written only while its team holds the dashboard's workspace, so
 * a grant added or removed re-projects the dashboards that team selected in that workspace. Run after the
 * team reconciler, in the same group, so a failure of either redelivers the grant event.
 */
const reconcileTeamWorkspaceEvents = async (
  events: ReadonlyArray<TAuthzedOutboxEvent>
): Promise<TAuthzedProjectionResult> => {
  const workspaceTeamGrants = secondaryTargets(byType(events, "workspace_team")).map(
    ({ primaryId, secondaryId }) => ({ teamId: secondaryId, workspaceId: primaryId })
  );
  const teamWorkspace = await runChunkedProjection(reconcileTeamWorkspaceRelationships, {
    teamIds: byType(events, "team").map(({ primaryId }) => primaryId),
    teamMemberships: secondaryTargets(byType(events, "team_membership")).map(
      ({ primaryId, secondaryId }) => ({ teamId: primaryId, userId: secondaryId })
    ),
    workspaceIds: byType(events, "workspace").map(({ primaryId }) => primaryId),
    workspaceTeamGrants,
  });
  if (teamWorkspace.status !== "projected") return teamWorkspace;

  return runChunkedProjection(reconcileDashboardRelationships, {
    dashboardIds: await readDashboardIdsSelectedByGrants(workspaceTeamGrants),
  });
};

/**
 * One delivery group per reconciler call.
 *
 * The grouping is the attribution boundary: a failure is charged to the events that were in flight
 * with it and to nothing else. `run` rebuilds its targets from the events it is handed rather than
 * from the surrounding batch, which is what lets a failed group be re-run over a subset.
 */
export type TDeliveryGroup = Readonly<{
  events: ReadonlyArray<TAuthzedOutboxEvent>;
  run: (events: ReadonlyArray<TAuthzedOutboxEvent>) => Promise<TAuthzedProjectionResult>;
}>;

export const buildDeliveryGroups = (grouped: TGroupedEvents): ReadonlyArray<TDeliveryGroup> => {
  const collect = (
    ...targetTypes: ReadonlyArray<TAuthzedOutboxTargetType>
  ): ReadonlyArray<TAuthzedOutboxEvent> => targetTypes.flatMap((type) => [...(grouped.get(type) ?? [])]);

  const groups: ReadonlyArray<TDeliveryGroup> = [
    {
      events: collect("knowledge_graph_mcp"),
      run: (events) =>
        runChunkedProjection(reconcileKnowledgeGraphMcpRelationships, {
          grantIds: events.map(({ primaryId }) => primaryId),
        }),
    },
    {
      events: collect("knowledge_graph_api_key"),
      run: (events) =>
        runChunkedProjection(reconcileKnowledgeGraphApiKeyRelationships, {
          apiKeyIds: events.map(({ primaryId }) => primaryId),
        }),
    },
    {
      events: collect("knowledge_graph", "knowledge_graph_organization"),
      run: (events) =>
        runChunkedProjection(reconcileKnowledgeGraphRelationships, {
          graphIds: byType(events, "knowledge_graph").map(({ primaryId }) => primaryId),
          organizationIds: byType(events, "knowledge_graph_organization").map(({ primaryId }) => primaryId),
        }),
    },
    {
      events: collect("membership"),
      run: (events) =>
        runChunkedProjection(reconcileOrganizationMemberships, {
          memberships: secondaryTargets(events).map(({ primaryId, secondaryId }) => ({
            organizationId: primaryId,
            userId: secondaryId,
          })),
        }),
    },
    { events: collect("organization"), run: reconcileOrganizations },
    { events: collect("user"), run: reconcileUsers },
    {
      events: collect("team", "team_membership", "workspace", "workspace_team"),
      run: reconcileTeamWorkspaceEvents,
    },
    {
      events: collect("api_key", "api_key_workspace"),
      run: (events) =>
        runChunkedProjection(reconcileApiKeyRelationships, {
          apiKeyIds: byType(events, "api_key").map(({ primaryId }) => primaryId),
          apiKeyWorkspaceGrants: secondaryTargets(byType(events, "api_key_workspace")).map(
            ({ primaryId, secondaryId }) => ({ apiKeyId: primaryId, workspaceId: secondaryId })
          ),
        }),
    },
    {
      events: collect("feedback_directory", "feedback_directory_assignment"),
      run: (events) =>
        runChunkedProjection(reconcileFeedbackDirectoryRelationships, {
          assignments: secondaryTargets(byType(events, "feedback_directory_assignment")).map(
            ({ primaryId, secondaryId }) => ({ feedbackDirectoryId: primaryId, workspaceId: secondaryId })
          ),
          feedbackDirectoryIds: byType(events, "feedback_directory").map(({ primaryId }) => primaryId),
        }),
    },
    {
      events: collect("mcp_grant"),
      run: (events) =>
        runChunkedProjection(reconcileMcpGrantRelationships, {
          grantIds: events.map(({ primaryId }) => primaryId),
        }),
    },
    {
      events: collect("survey"),
      run: (events) => reconcileSurveyRelationships(events.map(({ primaryId }) => primaryId)),
    },
    {
      events: collect("dashboard", "dashboard_page"),
      run: (events) =>
        runChunkedProjection(reconcileDashboardRelationships, {
          dashboardIds: byType(events, "dashboard").map(({ primaryId }) => primaryId),
          pageIds: byType(events, "dashboard_page").map(({ primaryId }) => primaryId),
        }),
    },
    {
      events: collect("brand_kit"),
      run: (events) =>
        runChunkedProjection(reconcileBrandKitRelationships, {
          brandKitIds: events.map(({ primaryId }) => primaryId),
        }),
    },
  ];

  return groups.filter(({ events }) => events.length > 0);
};

import "server-only";
import { type TAuthzedSourceRef } from "./backfill-diff";
import {
  type TAuthzedApiKeyWorkspaceTarget,
  type TAuthzedFeedbackDirectoryAssignmentTarget,
  type TAuthzedMcpGrantSelectionTarget,
  type TAuthzedMembershipTarget,
  type TAuthzedTeamMembershipTarget,
  type TAuthzedWorkspaceTeamTarget,
} from "./backfill-source";
import { type TAuthzedBackfillApply } from "./backfill-types";
import type { TKnowledgeGraphCredentialRef } from "./knowledge-graph-credential-ref";
import type { TKnowledgeGraphMcpRef } from "./knowledge-graph-mcp-ref";
import type { TAuthzedProjectionResult } from "./projection";
import { runChunked } from "./projection-chunks";

/** Bounded target lists, with credential deletions kept separate from source restoration. */
type TReconcileTargets = Readonly<{
  knowledgeGraphApiKeyIds: ReadonlyArray<string>;
  knowledgeGraphApiKeyPruneRefs: ReadonlyArray<TKnowledgeGraphCredentialRef>;
  knowledgeGraphMcpPruneRefs: ReadonlyArray<TKnowledgeGraphMcpRef>;
  knowledgeGraphIds: ReadonlyArray<string>;
  knowledgeGraphPruneIds: ReadonlyArray<string>;
  knowledgeGraphOrganizationPruneIds: ReadonlyArray<string>;
  knowledgeGraphOrganizationIds: ReadonlyArray<string>;
  apiKeyIds: ReadonlyArray<string>;
  apiKeyWorkspaceGrants: ReadonlyArray<TAuthzedApiKeyWorkspaceTarget>;
  brandKitIds: ReadonlyArray<string>;
  dashboardIds: ReadonlyArray<string>;
  dashboardPageIds: ReadonlyArray<string>;
  feedbackDirectoryAssignmentObjectIds: ReadonlyArray<string>;
  feedbackDirectoryAssignments: ReadonlyArray<TAuthzedFeedbackDirectoryAssignmentTarget>;
  feedbackDirectoryIds: ReadonlyArray<string>;
  mcpGrantIds: ReadonlyArray<string>;
  memberships: ReadonlyArray<TAuthzedMembershipTarget>;
  surveyIds: ReadonlyArray<string>;
  teamIds: ReadonlyArray<string>;
  teamMemberships: ReadonlyArray<TAuthzedTeamMembershipTarget>;
  workspaceIds: ReadonlyArray<string>;
  workspaceTeamGrants: ReadonlyArray<TAuthzedWorkspaceTeamTarget>;
}>;

export const NO_TARGETS: TReconcileTargets = {
  knowledgeGraphApiKeyIds: [],
  knowledgeGraphApiKeyPruneRefs: [],
  knowledgeGraphMcpPruneRefs: [],
  knowledgeGraphIds: [],
  knowledgeGraphPruneIds: [],
  knowledgeGraphOrganizationPruneIds: [],
  knowledgeGraphOrganizationIds: [],
  apiKeyIds: [],
  apiKeyWorkspaceGrants: [],
  brandKitIds: [],
  dashboardIds: [],
  dashboardPageIds: [],
  feedbackDirectoryAssignmentObjectIds: [],
  feedbackDirectoryAssignments: [],
  feedbackDirectoryIds: [],
  mcpGrantIds: [],
  memberships: [],
  surveyIds: [],
  teamIds: [],
  teamMemberships: [],
  workspaceIds: [],
  workspaceTeamGrants: [],
};

/**
 * Turn missing source records into reconciler targets.
 *
 * A record PostgreSQL does not hold becomes a *target*, never a delete instruction. The reconciler
 * re-reads PostgreSQL and decides, so a record recreated between the observation and the reconcile is
 * written rather than deleted — the race resolves toward granting access, not revoking it. That
 * indirection is the core reason repair is safe.
 */
export const toRepairTargets = (refs: ReadonlyArray<TAuthzedSourceRef>): TReconcileTargets => {
  const knowledgeGraphApiKeyIds: string[] = [];
  const knowledgeGraphApiKeyPruneRefs: TKnowledgeGraphCredentialRef[] = [];
  const knowledgeGraphMcpPruneRefs: TKnowledgeGraphMcpRef[] = [];
  const knowledgeGraphIds: string[] = [];
  const knowledgeGraphPruneIds: string[] = [];
  const knowledgeGraphOrganizationPruneIds: string[] = [];
  const knowledgeGraphOrganizationIds: string[] = [];
  const apiKeyIds: string[] = [];
  const apiKeyWorkspaceGrants: TAuthzedApiKeyWorkspaceTarget[] = [];
  const brandKitIds: string[] = [];
  const dashboardIds: string[] = [];
  const dashboardPageIds: string[] = [];
  const feedbackDirectoryAssignmentObjectIds: string[] = [];
  const feedbackDirectoryAssignments: TAuthzedFeedbackDirectoryAssignmentTarget[] = [];
  const feedbackDirectoryIds: string[] = [];
  const mcpGrantIds: string[] = [];
  const memberships: TAuthzedMembershipTarget[] = [];
  const surveyIds: string[] = [];
  const teamIds: string[] = [];
  const teamMemberships: TAuthzedTeamMembershipTarget[] = [];
  const workspaceIds: string[] = [];
  const workspaceTeamGrants: TAuthzedWorkspaceTeamTarget[] = [];

  for (const ref of refs) {
    switch (ref.kind) {
      case "knowledgeGraphMcpGrant":
      case "knowledgeGraphMcpOrganization":
        knowledgeGraphMcpPruneRefs.push(ref);
        break;
      case "knowledgeGraphApiKeyGrant":
      case "knowledgeGraphApiKeyOrganization":
        knowledgeGraphApiKeyPruneRefs.push(ref);
        break;
      case "knowledgeGraph":
        knowledgeGraphPruneIds.push(ref.graphId);
        break;
      case "knowledgeGraphOrganization":
        knowledgeGraphOrganizationPruneIds.push(ref.organizationId);
        break;
      case "apiKey":
        apiKeyIds.push(ref.apiKeyId);
        break;
      case "apiKeyWorkspaceGrant":
        apiKeyWorkspaceGrants.push({ apiKeyId: ref.apiKeyId, workspaceId: ref.workspaceId });
        break;
      case "brandKit":
        brandKitIds.push(ref.brandKitId);
        break;
      case "dashboard":
        dashboardIds.push(ref.dashboardId);
        break;
      case "dashboardPage":
        dashboardPageIds.push(ref.pageId);
        break;
      case "feedbackDirectory":
        feedbackDirectoryIds.push(ref.feedbackDirectoryId);
        break;
      case "feedbackDirectoryAssignment":
        if (ref.feedbackDirectoryId !== undefined && ref.workspaceId !== undefined) {
          feedbackDirectoryAssignments.push({
            feedbackDirectoryId: ref.feedbackDirectoryId,
            workspaceId: ref.workspaceId,
          });
        } else {
          feedbackDirectoryAssignmentObjectIds.push(ref.assignmentId);
        }
        break;
      case "mcpGrantSelection":
        mcpGrantIds.push(ref.grantId);
        break;
      case "membership":
        memberships.push({ organizationId: ref.organizationId, userId: ref.userId });
        break;
      case "survey":
        surveyIds.push(ref.surveyId);
        break;
      case "team":
        teamIds.push(ref.teamId);
        break;
      case "teamMembership":
        teamMemberships.push({ teamId: ref.teamId, userId: ref.userId });
        break;
      case "workspace":
        workspaceIds.push(ref.workspaceId);
        break;
      case "workspaceTeamGrant":
        workspaceTeamGrants.push({ teamId: ref.teamId, workspaceId: ref.workspaceId });
        break;
    }
  }

  return {
    knowledgeGraphApiKeyIds,
    knowledgeGraphApiKeyPruneRefs,
    knowledgeGraphMcpPruneRefs,
    knowledgeGraphIds,
    knowledgeGraphPruneIds,
    knowledgeGraphOrganizationPruneIds,
    knowledgeGraphOrganizationIds,
    apiKeyIds,
    apiKeyWorkspaceGrants,
    brandKitIds,
    dashboardIds,
    dashboardPageIds,
    feedbackDirectoryAssignmentObjectIds,
    feedbackDirectoryAssignments,
    feedbackDirectoryIds,
    mcpGrantIds,
    memberships,
    surveyIds,
    teamIds,
    teamMemberships,
    workspaceIds,
    workspaceTeamGrants,
  };
};

export const toMcpGrantIds = (
  selections: ReadonlyArray<TAuthzedMcpGrantSelectionTarget>
): ReadonlyArray<string> => [...new Set(selections.map(({ grantId }) => grantId))];

export const mergeTargets = (left: TReconcileTargets, right: TReconcileTargets): TReconcileTargets => ({
  knowledgeGraphMcpPruneRefs: [...left.knowledgeGraphMcpPruneRefs, ...right.knowledgeGraphMcpPruneRefs],
  knowledgeGraphApiKeyIds: [...left.knowledgeGraphApiKeyIds, ...right.knowledgeGraphApiKeyIds],
  knowledgeGraphApiKeyPruneRefs: [
    ...left.knowledgeGraphApiKeyPruneRefs,
    ...right.knowledgeGraphApiKeyPruneRefs,
  ],
  knowledgeGraphIds: [...left.knowledgeGraphIds, ...right.knowledgeGraphIds],
  knowledgeGraphPruneIds: [...left.knowledgeGraphPruneIds, ...right.knowledgeGraphPruneIds],
  knowledgeGraphOrganizationPruneIds: [
    ...left.knowledgeGraphOrganizationPruneIds,
    ...right.knowledgeGraphOrganizationPruneIds,
  ],
  knowledgeGraphOrganizationIds: [
    ...left.knowledgeGraphOrganizationIds,
    ...right.knowledgeGraphOrganizationIds,
  ],
  apiKeyIds: [...left.apiKeyIds, ...right.apiKeyIds],
  apiKeyWorkspaceGrants: [...left.apiKeyWorkspaceGrants, ...right.apiKeyWorkspaceGrants],
  brandKitIds: [...left.brandKitIds, ...right.brandKitIds],
  dashboardIds: [...left.dashboardIds, ...right.dashboardIds],
  dashboardPageIds: [...left.dashboardPageIds, ...right.dashboardPageIds],
  feedbackDirectoryAssignmentObjectIds: [
    ...left.feedbackDirectoryAssignmentObjectIds,
    ...right.feedbackDirectoryAssignmentObjectIds,
  ],
  feedbackDirectoryAssignments: [...left.feedbackDirectoryAssignments, ...right.feedbackDirectoryAssignments],
  feedbackDirectoryIds: [...left.feedbackDirectoryIds, ...right.feedbackDirectoryIds],
  mcpGrantIds: [...left.mcpGrantIds, ...right.mcpGrantIds],
  memberships: [...left.memberships, ...right.memberships],
  surveyIds: [...left.surveyIds, ...right.surveyIds],
  teamIds: [...left.teamIds, ...right.teamIds],
  teamMemberships: [...left.teamMemberships, ...right.teamMemberships],
  workspaceIds: [...left.workspaceIds, ...right.workspaceIds],
  workspaceTeamGrants: [...left.workspaceTeamGrants, ...right.workspaceTeamGrants],
});

/**
 * Reconcile every target list, reporting the first reconciler that did not project.
 *
 * Target lists are chunked together; each reconciler owns its source snapshot and locking strategy.
 *
 * `runBestEffortProjection` never throws; a reconciler hands back `{ status: "failed" }` instead. That
 * is what gives per-unit isolation for free, since one organization's AuthZed outage cannot abort the
 * sweep. `"disabled"` counts as a failure rather than a success — otherwise a run against an instance
 * with AuthZed switched off would report every organization as reconciled.
 */
export const reconcileTargets = async (
  apply: TAuthzedBackfillApply,
  targets: TReconcileTargets
): Promise<TAuthzedProjectionResult | undefined> => {
  // Stops at the first reconciler that does not project. Continuing would spend two more three-attempt
  // retry budgets against an instance already known to be unreachable, and the unit is failed either way.
  const steps = [
    () =>
      runChunked(
        (page: Readonly<{ pruneRefs: ReadonlyArray<TKnowledgeGraphMcpRef> }>) =>
          apply.reconcileKnowledgeGraphMcpGrants(page),
        { pruneRefs: targets.knowledgeGraphMcpPruneRefs }
      ),
    () =>
      runChunked(apply.reconcileKnowledgeGraphApiKeys, {
        apiKeyIds: targets.knowledgeGraphApiKeyIds,
        pruneRefs: targets.knowledgeGraphApiKeyPruneRefs,
      }),
    () =>
      runChunked(apply.reconcileKnowledgeGraphs, {
        graphIds: targets.knowledgeGraphIds,
        organizationIds: targets.knowledgeGraphOrganizationIds,
      }),
    () =>
      runChunked(apply.pruneKnowledgeGraphIdentities, {
        graphIds: targets.knowledgeGraphPruneIds,
        organizationIds: targets.knowledgeGraphOrganizationPruneIds,
      }),
    () => runChunked(apply.reconcileMemberships, { memberships: targets.memberships }),
    () =>
      runChunked(apply.reconcileTeamWorkspace, {
        teamIds: targets.teamIds,
        teamMemberships: targets.teamMemberships,
        workspaceIds: targets.workspaceIds,
        workspaceTeamGrants: targets.workspaceTeamGrants,
      }),
    () =>
      runChunked(apply.reconcileApiKeys, {
        apiKeyIds: targets.apiKeyIds,
        apiKeyWorkspaceGrants: targets.apiKeyWorkspaceGrants,
      }),
    () =>
      runChunked(apply.reconcileFeedbackDirectories, {
        assignments: targets.feedbackDirectoryAssignments,
        feedbackDirectoryIds: targets.feedbackDirectoryIds,
      }),
    () =>
      runChunked(
        ({ assignmentIds }: Readonly<{ assignmentIds: ReadonlyArray<string> }>) =>
          apply.deleteFeedbackDirectoryAssignmentResources(assignmentIds),
        { assignmentIds: targets.feedbackDirectoryAssignmentObjectIds }
      ),
    () =>
      runChunked(
        ({ surveyIds }: Readonly<{ surveyIds: ReadonlyArray<string> }>) => apply.reconcileSurveys(surveyIds),
        { surveyIds: targets.surveyIds }
      ),
    () => runChunked(apply.reconcileMcpGrants, { grantIds: [...new Set(targets.mcpGrantIds)] }),
    // After the team reconciler, like the outbox: a dashboard's `selected_by_team` edges read the team
    // grants that step just converged.
    () =>
      runChunked(apply.reconcileDashboards, {
        dashboardIds: targets.dashboardIds,
        pageIds: targets.dashboardPageIds,
      }),
    () => runChunked(apply.reconcileBrandKits, { brandKitIds: targets.brandKitIds }),
  ];

  for (const step of steps) {
    const outcome = await step();
    if (outcome !== null && outcome.status !== "projected") {
      return outcome;
    }
  }

  return undefined;
};

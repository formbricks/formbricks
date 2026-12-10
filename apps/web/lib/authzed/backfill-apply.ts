import "server-only";
import { reconcileApiKeyRelationships } from "./api-key";
import type { TAuthzedBackfillApply } from "./backfill";
import { reconcileBrandKitRelationships } from "./brand-kit";
import { reconcileDashboardRelationships } from "./dashboard";
import {
  deleteFeedbackDirectoryAssignmentRelationships,
  reconcileFeedbackDirectoryRelationships,
} from "./feedback-directory";
import { pruneKnowledgeGraphIdentities, repairKnowledgeGraphRelationships } from "./knowledge-graph";
import { repairKnowledgeGraphApiKeyRelationships } from "./knowledge-graph-api-key";
import { repairKnowledgeGraphMcpRelationships } from "./knowledge-graph-mcp";
import { reconcileMcpGrantRelationships } from "./mcp-grant";
import { reconcileOrganizationMemberships } from "./organization-membership";
import { reconcileSurveyRelationships } from "./survey";
import { reconcileTeamWorkspaceRelationships } from "./team-workspace";

const INERT_RESULT = { passes: 0, status: "projected" } as const;
const inert = () => Promise.resolve(INERT_RESULT);

/** No-op write capability used when the shared orchestrator runs in dry-run mode. */
export const createAuthzedBackfillNoopApply = (): TAuthzedBackfillApply => ({
  pruneKnowledgeGraphIdentities: inert,
  deleteFeedbackDirectoryAssignmentResources: inert,
  reconcileApiKeys: inert,
  reconcileKnowledgeGraphApiKeys: inert,
  reconcileKnowledgeGraphMcpGrants: inert,
  reconcileKnowledgeGraphs: inert,
  reconcileBrandKits: inert,
  reconcileDashboards: inert,
  reconcileFeedbackDirectories: inert,
  reconcileMcpGrants: inert,
  reconcileMemberships: inert,
  reconcileSurveys: inert,
  reconcileTeamWorkspace: inert,
});

/** Internal write capability shared by the operator CLI and the scheduled attributable repair. */
export const createAuthzedBackfillApply = (): TAuthzedBackfillApply => ({
  pruneKnowledgeGraphIdentities,
  deleteFeedbackDirectoryAssignmentResources: deleteFeedbackDirectoryAssignmentRelationships,
  reconcileApiKeys: reconcileApiKeyRelationships,
  reconcileKnowledgeGraphApiKeys: repairKnowledgeGraphApiKeyRelationships,
  reconcileKnowledgeGraphMcpGrants: repairKnowledgeGraphMcpRelationships,
  reconcileKnowledgeGraphs: repairKnowledgeGraphRelationships,
  reconcileBrandKits: reconcileBrandKitRelationships,
  reconcileDashboards: reconcileDashboardRelationships,
  reconcileFeedbackDirectories: reconcileFeedbackDirectoryRelationships,
  reconcileMcpGrants: reconcileMcpGrantRelationships,
  reconcileMemberships: reconcileOrganizationMemberships,
  reconcileSurveys: reconcileSurveyRelationships,
  reconcileTeamWorkspace: reconcileTeamWorkspaceRelationships,
});

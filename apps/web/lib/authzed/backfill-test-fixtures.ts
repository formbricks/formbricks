import { beforeEach, vi } from "vitest";
import type { TAuthzedBackfillRequest } from "./backfill";
import type { TAuthzedOrganizationSource } from "./backfill-source";

export const { readFileSync } = await import("node:fs");

export const { runAuthzedBackfill } = await import("./backfill");

export type { TAuthzedBackfillRequest } from "./backfill";
export const source = await import("./backfill-source");

export type { TAuthzedOrganizationSource } from "./backfill-source";
export const {
  AUTHZED_BACKFILL_ORGANIZATION_CONCURRENCY,
  AUTHZED_MAX_RELATIONSHIP_READS,
  AUTHZED_MAX_TRACKED_ORPHAN_REFS,
  AUTHZED_TARGET_CHUNK_SIZE,
} = await import("./constants");
export const { AUTHZED_ERROR_CODES, AuthzedError } = await import("./errors");

vi.mock("./backfill-source", () => ({
  findMismatchedParentEdges: vi.fn(),
  findMissingSourceRefs: vi.fn(),
  organizationExists: vi.fn(),
  readKnowledgeGraphApiKeySource: vi.fn(),
  readKnowledgeGraphMcpGrantIdPage: vi.fn(),
  readKnowledgeGraphMcpSource: vi.fn(),
  readOrganizationIdPage: vi.fn(),
  readOrganizationSource: vi.fn(),
  readSurveyIdPage: vi.fn(),
  readSurveySource: vi.fn(),
  readWorkspaceSource: vi.fn(),
}));

const apply = {
  pruneKnowledgeGraphIdentities: vi.fn(),
  reconcileKnowledgeGraphApiKeys: vi.fn(),
  reconcileKnowledgeGraphMcpGrants: vi.fn(),
  reconcileKnowledgeGraphs: vi.fn(),
  deleteFeedbackDirectoryAssignmentResources: vi.fn(),
  reconcileApiKeys: vi.fn(),
  reconcileBrandKits: vi.fn(),
  reconcileDashboards: vi.fn(),
  reconcileFeedbackDirectories: vi.fn(),
  reconcileMcpGrants: vi.fn(),
  reconcileMemberships: vi.fn(),
  reconcileSurveys: vi.fn(),
  reconcileTeamWorkspace: vi.fn(),
};

const readRelationships = vi.fn();

const dependencies = { apply, client: { readRelationships } };

const PROJECTED = { passes: 1, status: "projected" } as const;

// Annotated, so adding a field to the source type is a compile error here rather than a pile of
// `undefined.length` failures at runtime.
const emptySource: TAuthzedOrganizationSource = {
  knowledgeGraphIds: [],
  knowledgeGraphOrganizationIds: [],
  apiKeyIds: [],
  apiKeyWorkspaceGrants: [],
  brandKitIds: [],
  dashboardIds: [],
  dashboardPageIds: [],
  expectedRelationships: [],
  feedbackDirectoryAssignments: [],
  feedbackDirectoryIds: [],
  invalidApiKeyWorkspaceGrants: [],
  invalidFeedbackDirectoryAssignments: [],
  invalidWorkspaceTeamGrants: [],
  mcpGrantSelections: [],
  memberships: [],
  teamIds: [],
  teamMemberships: [],
  workspaceIds: [],
  workspaceTeamGrants: [],
};

const request = (overrides: Partial<TAuthzedBackfillRequest> = {}): TAuthzedBackfillRequest => ({
  maxPrune: 500,
  mode: "apply",
  prune: false,
  scope: { kind: "organization", organizationId: "org-1" },
  ...overrides,
});

const emptyPage = { cursor: null, relationships: [], snapshot: null };

beforeEach(() => {
  vi.clearAllMocks();
  apply.pruneKnowledgeGraphIdentities.mockResolvedValue(PROJECTED);
  apply.reconcileKnowledgeGraphApiKeys.mockResolvedValue(PROJECTED);
  apply.reconcileKnowledgeGraphMcpGrants.mockResolvedValue(PROJECTED);
  vi.mocked(source.readKnowledgeGraphMcpGrantIdPage).mockResolvedValue({ ids: [], throughId: null });
  vi.mocked(source.readKnowledgeGraphMcpSource).mockResolvedValue([]);
  vi.mocked(source.readKnowledgeGraphApiKeySource).mockResolvedValue([]);
  apply.reconcileKnowledgeGraphs.mockResolvedValue(PROJECTED);
  apply.reconcileApiKeys.mockResolvedValue(PROJECTED);
  apply.reconcileBrandKits.mockResolvedValue(PROJECTED);
  apply.reconcileDashboards.mockResolvedValue(PROJECTED);
  apply.deleteFeedbackDirectoryAssignmentResources.mockResolvedValue(PROJECTED);
  apply.reconcileFeedbackDirectories.mockResolvedValue(PROJECTED);
  apply.reconcileMcpGrants.mockResolvedValue(PROJECTED);
  apply.reconcileMemberships.mockResolvedValue(PROJECTED);
  apply.reconcileSurveys.mockResolvedValue(PROJECTED);
  apply.reconcileTeamWorkspace.mockResolvedValue(PROJECTED);
  readRelationships.mockResolvedValue(emptyPage);
  vi.mocked(source.readSurveyIdPage).mockResolvedValue([]);
  vi.mocked(source.readSurveySource).mockResolvedValue({ expectedRelationships: [], surveyIds: [] });
  vi.mocked(source.organizationExists).mockResolvedValue(true);
  vi.mocked(source.readOrganizationSource).mockResolvedValue(emptySource);
  vi.mocked(source.findMissingSourceRefs).mockResolvedValue([]);
  vi.mocked(source.findMismatchedParentEdges).mockResolvedValue([]);
  vi.mocked(source.readWorkspaceSource).mockResolvedValue({
    apiKeyWorkspaceGrants: [],
    dashboardIds: [],
    dashboardPageIds: [],
    expectedRelationships: [],
    feedbackDirectoryAssignments: [],
    invalidApiKeyWorkspaceGrants: [],
    invalidFeedbackDirectoryAssignments: [],
    invalidWorkspaceTeamGrants: [],
    mcpGrantSelections: [],
    organizationId: "org-1",
    surveyIds: [],
    workspaceExists: true,
    workspaceTeamGrants: [],
  });
  vi.mocked(source.readOrganizationIdPage).mockResolvedValue([]);
});

export { apply, readRelationships, dependencies, PROJECTED, emptySource, request, emptyPage };

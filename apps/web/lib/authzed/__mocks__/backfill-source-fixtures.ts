import { beforeEach, vi } from "vitest";

export const { prisma } = await import("@formbricks/database");
export type { TAuthzedSourceRef } from "../backfill-diff";
export const {
  findMismatchedParentEdges,
  findMissingSourceRefs,
  organizationExists,
  readOrganizationIdPage,
  readOrganizationSource,
  readSurveyIdPage,
  readSurveySource,
  readWorkspaceSource,
} = await import("../backfill-source");
export const { AUTHZED_BACKFILL_ORGANIZATION_PAGE_SIZE, AUTHZED_TARGET_CHUNK_SIZE } =
  await import("../constants");
export const { getFeedbackDirectoryAssignmentObjectId } = await import("../feedback-directory-assignment-id");

vi.mock("node:crypto", async (importOriginal) => importOriginal());

vi.mock("@formbricks/database", () => ({
  prisma: {
    knowledgeGraph: { findMany: vi.fn() },
    apiKey: { findMany: vi.fn() },
    apiKeyWorkspace: { findMany: vi.fn() },
    brandKit: { findMany: vi.fn() },
    dashboard: { findMany: vi.fn() },
    dashboardPage: { findMany: vi.fn() },
    feedbackDirectory: { findMany: vi.fn() },
    feedbackDirectoryWorkspace: { findMany: vi.fn() },
    mcpGrantOrganization: { findMany: vi.fn() },
    mcpGrantWorkspace: { findMany: vi.fn() },
    membership: { findMany: vi.fn() },
    organization: { count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
    survey: { findMany: vi.fn() },
    team: { findMany: vi.fn() },
    teamDashboard: { findMany: vi.fn() },
    teamUser: { findMany: vi.fn() },
    workspace: { findMany: vi.fn(), findUnique: vi.fn() },
    workspaceTeam: { findMany: vi.fn() },
  },
}));

const ORGANIZATION_ID = "org-1";

const setEmptySource = (): void => {
  vi.mocked(prisma.knowledgeGraph.findMany).mockResolvedValue([]);
  vi.mocked(prisma.organization.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.membership.findMany).mockResolvedValue([]);
  vi.mocked(prisma.team.findMany).mockResolvedValue([]);
  vi.mocked(prisma.workspace.findMany).mockResolvedValue([]);
  vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.apiKey.findMany).mockResolvedValue([]);
  vi.mocked(prisma.feedbackDirectory.findMany).mockResolvedValue([]);
  vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValue([]);
  vi.mocked(prisma.teamUser.findMany).mockResolvedValue([]);
  vi.mocked(prisma.workspaceTeam.findMany).mockResolvedValue([]);
  vi.mocked(prisma.apiKeyWorkspace.findMany).mockResolvedValue([]);
  vi.mocked(prisma.survey.findMany).mockResolvedValue([]);
  vi.mocked(prisma.mcpGrantOrganization.findMany).mockResolvedValue([]);
  vi.mocked(prisma.mcpGrantWorkspace.findMany).mockResolvedValue([]);
  vi.mocked(prisma.brandKit.findMany).mockResolvedValue([]);
  vi.mocked(prisma.dashboard.findMany).mockResolvedValue([]);
  vi.mocked(prisma.dashboardPage.findMany).mockResolvedValue([]);
  vi.mocked(prisma.teamDashboard.findMany).mockResolvedValue([]);
};

beforeEach(() => {
  vi.clearAllMocks();
  setEmptySource();
});

export { ORGANIZATION_ID, setEmptySource };

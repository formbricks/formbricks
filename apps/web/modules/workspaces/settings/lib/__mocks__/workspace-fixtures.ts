import { beforeEach, expect, vi } from "vitest";
import type { TWorkspace } from "@formbricks/types/workspace";

export const { prisma } = await import("@formbricks/database");
export const { Prisma } = await import("@formbricks/database/prisma");
export const { logger } = await import("@formbricks/logger");
export const {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  ValidationError,
} = await import("@formbricks/types/errors");

export type { TWorkspace } from "@formbricks/types/workspace";
export const { reconcileBrandKitRelationships } = await import("@/lib/authzed/brand-kit");
export const { reconcileFeedbackDirectoryRelationships } = await import("@/lib/authzed/feedback-directory");
export const { reconcileTeamWorkspaceRelationships } = await import("@/lib/authzed/team-workspace");
export const { deleteBrandKitFilesBestEffort } = await import("@/modules/brand-kits/lib/kit-storage");
export const { BRAND_KIT_ORGANIZATION_LIMIT } = await import("@/modules/brand-kits/types");
export const { enqueueWorkspaceDeletionCleanups } = await import("@/modules/deletion-cleanup/lib/enqueue");
export const { requestEmailAuditErasureRequired } =
  await import("@/modules/email/lib/email-audit-maintenance");
export const { deleteWorkspaceFilesBestEffort } = await import("@/modules/storage/service");
export const { invalidateWorkspaceStates } = await import("@/lib/cache/invalidate-workspace-states");
export const { createWorkspace, deleteWorkspace, deleteWorkspaceIfNotLast, updateWorkspace } =
  await import("../workspace");

vi.mock("server-only", () => ({}));

// `satisfies` (not a `: TWorkspace` annotation) keeps the literal type, whose required-and-null
// fields also satisfy the Prisma row shape that `prisma.workspace.update` mocks resolve to.
const baseWorkspace = {
  id: "p1",
  createdAt: new Date(),
  updatedAt: new Date(),
  name: "Workspace 1",
  appSetupCompleted: false,
  organizationId: "org1",
  legacyEnvironmentId: null,
  contactDirectoryId: null,
  knowledgeGraphId: "knowledge-graph-1",
  languages: [],
  recontactDays: 0,
  linkSurveyBranding: false,
  inAppSurveyBranding: false,
  config: { channel: null, industry: null },
  placement: "bottomRight",
  clickOutsideClose: false,
  overlay: "none",
  overlayColor: null,
  overlayOpacity: null,
  styling: { allowStyleOverwrite: true },
  logo: null,
  customHeadScripts: null,
  defaultBrandKitId: "clkit0000000000000000001",
} satisfies TWorkspace & { contactDirectoryId: null; knowledgeGraphId: string };

/**
 * The database row of a workspace: its theme and logo live on its Workspace default kit (ADR-0067), its
 * branding on its organization, and the services put them back where `TWorkspace` keeps them.
 */
const toRow = <T extends Partial<TWorkspace>>({
  styling,
  logo,
  linkSurveyBranding,
  inAppSurveyBranding,
  ...workspace
}: T) =>
  ({
    ...workspace,
    defaultBrandKitId: baseWorkspace.defaultBrandKitId,
    defaultBrandKit: { styling, logo },
    organization: { linkSurveyBranding, inAppSurveyBranding },
  }) as never;

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    workspace: {
      update: vi.fn(),
      create: vi.fn(),
      count: vi.fn(),
      delete: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    brandKit: {
      update: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn(),
      count: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    brandKitWorkspace: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    workspaceTeam: {
      createMany: vi.fn(),
    },
    team: {
      findMany: vi.fn(),
    },
    organization: {
      findUnique: vi.fn(),
    },
    feedbackDirectory: {
      upsert: vi.fn(),
      findFirst: vi.fn(),
    },
    feedbackDirectoryWorkspace: {
      count: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
    },
    survey: {
      findMany: vi.fn(),
    },
  },
}));

// ENG-1922: createWorkspace's org-scope guard queries team.findMany({ select: { id: true } }).
// Model exactly that projection for the mock — a single localized assertion instead of scattered
// `any` casts, so the fixture can't silently drift from the query's shape.
const mockOrgTeams = (...ids: string[]) =>
  ids.map((id) => ({ id })) as unknown as Awaited<ReturnType<typeof prisma.team.findMany>>;

vi.mock("@/lib/cache/invalidate-workspace-states", () => ({ invalidateWorkspaceStates: vi.fn() }));

vi.mock("@/lib/authzed/team-workspace", () => ({
  reconcileTeamWorkspaceRelationships: vi.fn(),
}));

// The orphaned-kit cleanup of a workspace deletion runs against real PostgreSQL in
// modules/brand-kits/lib/workspace-deletion.integration.test.ts.
vi.mock("@/modules/brand-kits/lib/kit-storage", () => ({
  deleteBrandKitFilesBestEffort: vi.fn(),
  retainKitReferencedFiles: vi.fn(async () => new Set(["ws/public/kept.png"])),
}));

vi.mock("@/lib/authzed/brand-kit", () => ({
  reconcileBrandKitRelationships: vi.fn(),
}));

vi.mock("@/lib/authzed/feedback-directory", () => ({
  reconcileFeedbackDirectoryRelationships: vi.fn(),
}));

const expectNoFrdSideEffects = () => {
  expect(prisma.feedbackDirectory.upsert).not.toHaveBeenCalled();
  expect(prisma.feedbackDirectory.findFirst).not.toHaveBeenCalled();
  expect(prisma.feedbackDirectoryWorkspace.count).not.toHaveBeenCalled();
  expect(prisma.feedbackDirectoryWorkspace.create).not.toHaveBeenCalled();
};

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@/modules/storage/service", () => ({
  deleteWorkspaceFilesBestEffort: vi.fn(),
}));

vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({
  enqueueWorkspaceDeletionCleanups: vi.fn().mockResolvedValue(undefined),
}));

// Existing cases exercise everything but the cap; it has its own describe below (ENG-3921).
const NEW_ORGANIZATION = { workspaceLimit: null };

const ORGANIZATION_KIT_ID = "clorgkit1111111111111111111";

/** What createWorkspace returns for a workspace that started with the Organization default kit. */
const inherited = <T extends object>(workspace: T) => ({ ...workspace, freshBrandKit: null });

beforeEach(() => {
  vi.clearAllMocks();
  // createWorkspace runs its ownership check and both writes in one transaction. Hand the callback
  // the same prisma mock so assertions stay on `prisma.*` and a rollback surfaces as a throw.
  vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
  vi.mocked(requestEmailAuditErasureRequired).mockResolvedValue(undefined);
  vi.mocked(enqueueWorkspaceDeletionCleanups).mockResolvedValue(undefined);
  vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValue([]);
  vi.mocked(prisma.survey.findMany).mockResolvedValue([]);
  vi.mocked(prisma.brandKitWorkspace.findMany).mockResolvedValue([]);
  // The organization row createWorkspace locks first: it has an Organization default kit.
  vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: "org1", defaultBrandKitId: ORGANIZATION_KIT_ID }]);
});

export {
  baseWorkspace,
  toRow,
  mockOrgTeams,
  expectNoFrdSideEffects,
  NEW_ORGANIZATION,
  ORGANIZATION_KIT_ID,
  inherited,
};

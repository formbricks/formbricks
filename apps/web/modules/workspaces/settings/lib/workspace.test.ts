import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  ValidationError,
} from "@formbricks/types/errors";
import { TWorkspace } from "@formbricks/types/workspace";
import { reconcileBrandKitRelationships } from "@/lib/authzed/brand-kit";
import { reconcileFeedbackDirectoryRelationships } from "@/lib/authzed/feedback-directory";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { deleteBrandKitFilesBestEffort } from "@/modules/brand-kits/lib/kit-storage";
import { BRAND_KIT_ORGANIZATION_LIMIT } from "@/modules/brand-kits/types";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { deleteWorkspaceFilesBestEffort } from "@/modules/storage/service";
import { createWorkspace, deleteWorkspace, deleteWorkspaceIfNotLast, updateWorkspace } from "./workspace";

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
  },
}));

// ENG-1922: createWorkspace's org-scope guard queries team.findMany({ select: { id: true } }).
// Model exactly that projection for the mock — a single localized assertion instead of scattered
// `any` casts, so the fixture can't silently drift from the query's shape.
const mockOrgTeams = (...ids: string[]) =>
  ids.map((id) => ({ id })) as unknown as Awaited<ReturnType<typeof prisma.team.findMany>>;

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

// Existing cases exercise everything but the cap; it has its own describe below (ENG-3921).
const NEW_ORGANIZATION = { workspaceLimit: null };
const ORGANIZATION_KIT_ID = "clorgkit1111111111111111111";
/** What createWorkspace returns for a workspace that started with the Organization default kit. */
const inherited = <T extends object>(workspace: T) => ({ ...workspace, freshBrandKit: null });

describe("workspace lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // createWorkspace runs its ownership check and both writes in one transaction. Hand the callback
    // the same prisma mock so assertions stay on `prisma.*` and a rollback surfaces as a throw.
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
    vi.mocked(requestEmailAuditErasureRequired).mockResolvedValue(undefined);
    vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValue([]);
    vi.mocked(prisma.brandKitWorkspace.findMany).mockResolvedValue([]);
    // The organization row createWorkspace locks first: it has an Organization default kit.
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: "org1", defaultBrandKitId: ORGANIZATION_KIT_ID }]);
  });

  describe("updateWorkspace", () => {
    test("updates workspace and revalidates cache", async () => {
      vi.mocked(prisma.workspace.update).mockResolvedValueOnce(toRow(baseWorkspace));
      const result = await updateWorkspace("p1", {
        name: "Workspace 1",
      });
      expect(result).toEqual(baseWorkspace);
      expect(prisma.workspace.update).toHaveBeenCalled();
      expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({ workspaceIds: ["p1"] });
    });

    test("never writes custom CSS through a general workspace update (ENG-2949)", async () => {
      vi.mocked(prisma.workspace.update).mockResolvedValueOnce(toRow(baseWorkspace));

      await updateWorkspace("p1", {
        name: "Workspace 1",
        customCss: {
          light: { source: "a{}", compiled: "#fbjs{position:fixed}" },
          dark: null,
          processorVersion: 1,
        },
        customCssPrevious: null,
      } as never);

      const { data } = vi.mocked(prisma.workspace.update).mock.calls[0][0];
      expect(data).toEqual({ name: "Workspace 1" });
    });

    test("throws DatabaseError on Prisma error", async () => {
      vi.mocked(prisma.workspace.update).mockRejectedValueOnce(
        new (class extends Error {
          constructor() {
            super();
            this.message = "fail";
          }
        })()
      );
      await expect(updateWorkspace("p1", { name: "Workspace 1" })).rejects.toThrow();
    });

    test("throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
        code: "P2010",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.workspace.update).mockRejectedValueOnce(prismaError);
      await expect(updateWorkspace("p1", { name: "Workspace 1" })).rejects.toThrow(DatabaseError);
    });

    test("throws InvalidInputError when the new name is already taken in the organization (ENG-7509)", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError(
        "Unique constraint failed on the constraint: `Workspace_organizationId_name_key`",
        { code: "P2002", clientVersion: "5.0.0", meta: { target: ["organizationId", "name"] } }
      );
      vi.mocked(prisma.workspace.update).mockRejectedValueOnce(prismaError);

      const rename = updateWorkspace("p1", { name: "Workspace 1" });

      await expect(rename).rejects.toThrow(InvalidInputError);
      await expect(rename).rejects.toThrow("A workspace with this name already exists in your organization");
      expect(reconcileTeamWorkspaceRelationships).not.toHaveBeenCalled();
    });

    test("keeps a unique violation on any other key a DatabaseError", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "5.0.0",
        meta: { target: ["legacyEnvironmentId"] },
      });
      vi.mocked(prisma.workspace.update).mockRejectedValueOnce(prismaError);

      await expect(updateWorkspace("p1", { name: "Workspace 1" })).rejects.toThrow(DatabaseError);
    });

    test("rethrows non-Prisma errors", async () => {
      vi.mocked(prisma.workspace.update).mockRejectedValueOnce(new Error("boom"));
      await expect(updateWorkspace("p1", { name: "Workspace 1" })).rejects.toThrow("boom");
    });

    test("returns workspace data without Zod validation", async () => {
      vi.mocked(prisma.workspace.update).mockResolvedValueOnce(toRow({ ...baseWorkspace, id: 123 as never }));
      const result = await updateWorkspace("p1", { name: "Workspace 1" });
      expect(result).toEqual({ ...baseWorkspace, id: 123 });
    });

    // ADR-0067: the theme and logo belong to the Workspace default kit, which other workspaces may share; a
    // workspace manager must not change them through a workspace update.
    test("never writes a theme or logo, to the workspace or its default kit", async () => {
      vi.mocked(prisma.workspace.update).mockResolvedValueOnce(toRow(baseWorkspace));

      await updateWorkspace("p1", {
        name: "Workspace 1",
        styling: { allowStyleOverwrite: false },
        logo: { url: "https://example.com/logo.png" },
        expectedUpdatedAt: new Date(),
      });

      expect(vi.mocked(prisma.workspace.update).mock.calls[0][0].data).toEqual({ name: "Workspace 1" });
      expect(prisma.brandKit.update).not.toHaveBeenCalled();
    });

    // ENG-1919: a workspace must not be moved to another organization via update.
    test("never persists a caller-supplied organizationId", async () => {
      vi.mocked(prisma.workspace.update).mockResolvedValueOnce(toRow(baseWorkspace));
      await updateWorkspace("p1", { name: "Workspace 1", organizationId: "attacker-target-org" });
      const arg = vi.mocked(prisma.workspace.update).mock.calls[0][0];
      expect(arg.data).not.toHaveProperty("organizationId");
    });
  });

  describe("createWorkspace", () => {
    test("creates workspace with team links and no FRD side-effects", async () => {
      const createdWorkspace = { ...baseWorkspace, id: "p2" };
      vi.mocked(prisma.team.findMany).mockResolvedValueOnce(mockOrgTeams("t1"));
      vi.mocked(prisma.workspace.create).mockResolvedValueOnce(toRow(createdWorkspace));
      vi.mocked(prisma.workspaceTeam.createMany).mockResolvedValueOnce(
        {} as Awaited<ReturnType<typeof prisma.workspaceTeam.createMany>>
      );

      const result = await createWorkspace(
        "org1",
        { name: "Workspace 1", teamIds: ["t1"] },
        NEW_ORGANIZATION
      );

      expect(result).toEqual(inherited(createdWorkspace));
      // ENG-1922: teamIds must be validated against the target org before linking.
      expect(prisma.team.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { in: ["t1"] }, organizationId: "org1" } })
      );
      expect(prisma.workspace.create).toHaveBeenCalled();
      expect(prisma.workspaceTeam.createMany).toHaveBeenCalled();
      expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
        workspaceIds: ["p2"],
        workspaceTeamGrants: [{ teamId: "t1", workspaceId: "p2" }],
      });
      // ADR-0068: the default kit the triggers gave the workspace is projected right after the commit.
      expect(reconcileBrandKitRelationships).toHaveBeenCalledWith({
        brandKitIds: [baseWorkspace.defaultBrandKitId],
      });
      expectNoFrdSideEffects();
    });

    // ADR-0067: the database gives a new workspace its kit (the Organization default kit, or a fresh one
    // with Page font on, ENG-3864). A theme or logo in the input would edit a kit others may share.
    test("takes no theme or logo from the input and returns its default kit's look", async () => {
      vi.mocked(prisma.workspace.create).mockResolvedValue(toRow(baseWorkspace));

      const result = await createWorkspace(
        "org1",
        {
          name: "Branded",
          styling: { allowStyleOverwrite: false, brandColor: { light: "#0b5394" } },
          logo: { url: "https://cdn.example.com/logo.png" },
        },
        NEW_ORGANIZATION
      );

      const [[{ data }]] = vi.mocked(prisma.workspace.create).mock.calls;
      expect(data).not.toHaveProperty("styling");
      expect(data).not.toHaveProperty("logo");
      expect(result).toMatchObject({ styling: baseWorkspace.styling, logo: null });
    });

    // ENG-1922: a caller must not link a team from another organization to their workspace.
    test("rejects teamIds that belong to another organization", async () => {
      // Foreign team: the org-scoped lookup returns nothing.
      vi.mocked(prisma.team.findMany).mockResolvedValueOnce(mockOrgTeams());

      await expect(
        createWorkspace("org1", { name: "Workspace 1", teamIds: ["foreign-team"] }, NEW_ORGANIZATION)
      ).rejects.toThrow(ValidationError);

      // The membership check must run org-scoped...
      expect(prisma.team.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { in: ["foreign-team"] }, organizationId: "org1" } })
      );
      // ...and the workspace and the join rows must never be written.
      expect(prisma.workspace.create).not.toHaveBeenCalled();
      expect(prisma.workspaceTeam.createMany).not.toHaveBeenCalled();
      // The rejection is logged for security observability, naming only tenant ids (no PII).
      expect(logger.warn).toHaveBeenCalledWith(
        { organizationId: "org1", foreignTeamIds: ["foreign-team"] },
        expect.stringContaining("Rejected cross-organization team assignment")
      );
    });

    // ENG-1922: the rejection log must not fire when every team is in the caller's organization.
    test("does not log a cross-organization warning on the happy path", async () => {
      vi.mocked(prisma.team.findMany).mockResolvedValueOnce(mockOrgTeams("t1"));
      vi.mocked(prisma.workspace.create).mockResolvedValueOnce(toRow({ ...baseWorkspace, id: "p3" }));
      vi.mocked(prisma.workspaceTeam.createMany).mockResolvedValueOnce(
        {} as Awaited<ReturnType<typeof prisma.workspaceTeam.createMany>>
      );

      await createWorkspace("org1", { name: "Workspace 1", teamIds: ["t1"] }, NEW_ORGANIZATION);

      expect(logger.warn).not.toHaveBeenCalled();
    });

    // ENG-1922: a mix of own-org and foreign teamIds must be rejected wholesale (count mismatch),
    // not partially linked.
    test("rejects when only some teamIds belong to the organization", async () => {
      // Only t1 is in the org; the org-scoped lookup omits the foreign id.
      vi.mocked(prisma.team.findMany).mockResolvedValueOnce(mockOrgTeams("t1"));

      await expect(
        createWorkspace("org1", { name: "Workspace 1", teamIds: ["t1", "foreign-team"] }, NEW_ORGANIZATION)
      ).rejects.toThrow(ValidationError);

      expect(prisma.team.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { in: ["t1", "foreign-team"] }, organizationId: "org1" } })
      );
      expect(prisma.workspace.create).not.toHaveBeenCalled();
      expect(prisma.workspaceTeam.createMany).not.toHaveBeenCalled();
    });

    test("rejects duplicate teamIds", async () => {
      await expect(
        createWorkspace("org1", { name: "Workspace 1", teamIds: ["t1", "t1"] }, NEW_ORGANIZATION)
      ).rejects.toThrow(ValidationError);

      // Rejected before any lookup or write.
      expect(prisma.team.findMany).not.toHaveBeenCalled();
      expect(prisma.workspace.create).not.toHaveBeenCalled();
      expect(prisma.workspaceTeam.createMany).not.toHaveBeenCalled();
    });

    test("seeds English as the default survey language when creating a workspace", async () => {
      const createdWorkspace = { ...baseWorkspace, id: "p-language" };
      vi.mocked(prisma.workspace.create).mockResolvedValueOnce(toRow(createdWorkspace));

      await createWorkspace("org1", { name: "Workspace language" }, NEW_ORGANIZATION);

      const createArgs = vi.mocked(prisma.workspace.create).mock.calls[0][0];
      expect(createArgs.data).toHaveProperty("languages.create", [{ code: "en-US", alias: null }]);
    });

    test("creates a workspace with no contact directory and no attribute keys", async () => {
      const createdWorkspace = { ...baseWorkspace, id: "p-defaults" };
      vi.mocked(prisma.workspace.create).mockResolvedValueOnce(toRow(createdWorkspace));

      await createWorkspace("org1", { name: "Workspace defaults" }, NEW_ORGANIZATION);

      const createArgs = vi.mocked(prisma.workspace.create).mock.calls[0][0];
      expect(createArgs.data).not.toHaveProperty("contactAttributeKeys");
      expect(createArgs.data).not.toHaveProperty("contactDirectory");
      expect(createArgs.data).not.toHaveProperty("contactDirectoryId");
    });

    test("creates workspace without teams and does not auto-link any FRD", async () => {
      const createdWorkspace = { ...baseWorkspace, id: "p3" };
      vi.mocked(prisma.workspace.create).mockResolvedValueOnce(toRow(createdWorkspace));

      const result = await createWorkspace("org1", { name: "Workspace No Teams" }, NEW_ORGANIZATION);

      expect(result).toEqual(inherited(createdWorkspace));
      expect(prisma.workspaceTeam.createMany).not.toHaveBeenCalled();
      expectNoFrdSideEffects();
    });

    test("does not upsert a Default Feedback Directory under any flow", async () => {
      const createdWorkspace = { ...baseWorkspace, id: "p4" };
      vi.mocked(prisma.workspace.create).mockResolvedValueOnce(toRow(createdWorkspace));

      await createWorkspace("org1", { name: "Second Workspace" }, NEW_ORGANIZATION);

      expect(prisma.feedbackDirectory.upsert).not.toHaveBeenCalled();
      expect(prisma.feedbackDirectoryWorkspace.create).not.toHaveBeenCalled();
    });

    test("throws ValidationError if name is missing", async () => {
      await expect(createWorkspace("org1", {}, NEW_ORGANIZATION)).rejects.toThrow(ValidationError);
    });

    test("throws InvalidInputError on unique constraint", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
        code: "P2002",
        clientVersion: "5.0.0",
        meta: { target: ["organizationId", "name"] },
      });
      vi.mocked(prisma.workspace.create).mockRejectedValueOnce(prismaError);
      await expect(createWorkspace("org1", { name: "Workspace 1" }, NEW_ORGANIZATION)).rejects.toThrow(
        InvalidInputError
      );
    });

    test("throws DatabaseError on Prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
        code: "P2001",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.workspace.create).mockRejectedValueOnce(prismaError);
      await expect(createWorkspace("org1", { name: "Workspace 1" }, NEW_ORGANIZATION)).rejects.toThrow(
        DatabaseError
      );
    });

    test("throws unknown error", async () => {
      vi.mocked(prisma.workspace.create).mockRejectedValueOnce(new Error("fail"));
      await expect(createWorkspace("org1", { name: "Workspace 1" }, NEW_ORGANIZATION)).rejects.toThrow(
        "fail"
      );
    });
  });

  // ENG-3921: the cap used to be a count compared in the action, outside the transaction, so a burst of
  // concurrent creates all passed it. The race itself is proven against real Postgres in
  // integration/workspace-limit-race.integration.test.ts; these pin the shape that makes it safe.
  describe("createWorkspace workspace limit", () => {
    const lockQuery = () => {
      const [strings, ...values] = vi.mocked(prisma.$queryRaw).mock.calls[0] as unknown as [
        TemplateStringsArray,
        ...unknown[],
      ];
      return { sql: strings.join("?"), values };
    };

    test("locks the organization, then counts, then creates — all inside the transaction", async () => {
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: "org1" }]);
      vi.mocked(prisma.workspace.count).mockResolvedValueOnce(2);
      vi.mocked(prisma.workspace.create).mockResolvedValueOnce(toRow(baseWorkspace));

      await expect(createWorkspace("org1", { name: "Workspace 3" }, { workspaceLimit: 3 })).resolves.toEqual(
        inherited(baseWorkspace)
      );

      const { sql, values } = lockQuery();
      expect(sql).toMatch(/FROM "Organization"\s+WHERE "id" = \?\s+FOR NO KEY UPDATE/);
      expect(values).toEqual(["org1"]);
      expect(prisma.workspace.count).toHaveBeenCalledWith({ where: { organizationId: "org1" } });

      const [lockOrder] = vi.mocked(prisma.$queryRaw).mock.invocationCallOrder;
      const [countOrder] = vi.mocked(prisma.workspace.count).mock.invocationCallOrder;
      const [createOrder] = vi.mocked(prisma.workspace.create).mock.invocationCallOrder;
      const [transactionOrder] = vi.mocked(prisma.$transaction).mock.invocationCallOrder;
      expect(transactionOrder).toBeLessThan(lockOrder);
      expect(lockOrder).toBeLessThan(countOrder);
      expect(countOrder).toBeLessThan(createOrder);
    });

    test("rejects at the limit without writing anything", async () => {
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: "org1" }]);
      vi.mocked(prisma.workspace.count).mockResolvedValueOnce(3);

      await expect(
        createWorkspace("org1", { name: "Workspace 4", teamIds: ["t1"] }, { workspaceLimit: 3 })
      ).rejects.toThrow(new OperationNotAllowedError("Organization workspace limit reached"));

      expect(prisma.team.findMany).not.toHaveBeenCalled();
      expect(prisma.workspace.create).not.toHaveBeenCalled();
      expect(prisma.workspaceTeam.createMany).not.toHaveBeenCalled();
      expect(reconcileTeamWorkspaceRelationships).not.toHaveBeenCalled();
    });

    test("rejects an organization that no longer exists before counting", async () => {
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);

      await expect(createWorkspace("org1", { name: "Workspace" }, { workspaceLimit: 3 })).rejects.toThrow(
        ResourceNotFoundError
      );

      expect(prisma.workspace.count).not.toHaveBeenCalled();
      expect(prisma.workspace.create).not.toHaveBeenCalled();
    });

    test.each([
      ["an unlimited plan", Infinity],
      ["a just-created organization", null],
    ])("counts no workspaces for %s", async (_label, workspaceLimit) => {
      vi.mocked(prisma.workspace.create).mockResolvedValueOnce(toRow(baseWorkspace));

      await createWorkspace("org1", { name: "Workspace" }, { workspaceLimit });

      expect(prisma.workspace.count).not.toHaveBeenCalled();
      expect(prisma.workspace.create).toHaveBeenCalled();
    });
  });

  // ADR-0067: without an Organization default kit, the database gives a new workspace a fresh kit.
  describe("createWorkspace fresh brand kit", () => {
    beforeEach(() => {
      vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: "org1", defaultBrandKitId: null }]);
    });

    test("names the fresh kit the workspace got, read in the creating transaction", async () => {
      vi.mocked(prisma.brandKit.count).mockResolvedValueOnce(3);
      vi.mocked(prisma.workspace.create).mockResolvedValueOnce(toRow(baseWorkspace));
      const fresh = { id: baseWorkspace.defaultBrandKitId, name: "Workspace" };
      vi.mocked(prisma.brandKit.findUniqueOrThrow).mockResolvedValueOnce(fresh as never);

      await expect(createWorkspace("org1", { name: "Workspace" }, NEW_ORGANIZATION)).resolves.toEqual({
        ...baseWorkspace,
        freshBrandKit: fresh,
      });
      expect(prisma.brandKit.findUniqueOrThrow).toHaveBeenCalledWith({
        where: { id: baseWorkspace.defaultBrandKitId },
        select: { id: true, name: true },
      });
    });

    test("refuses the workspace at the organization's kit limit, writing nothing", async () => {
      vi.mocked(prisma.brandKit.count).mockResolvedValueOnce(BRAND_KIT_ORGANIZATION_LIMIT);

      await expect(createWorkspace("org1", { name: "Workspace" }, NEW_ORGANIZATION)).rejects.toMatchObject({
        name: "BrandKitLimitReachedError",
        count: BRAND_KIT_ORGANIZATION_LIMIT,
        limit: BRAND_KIT_ORGANIZATION_LIMIT,
      });
      expect(prisma.brandKit.count).toHaveBeenCalledWith({ where: { organizationId: "org1" } });
      expect(prisma.workspace.create).not.toHaveBeenCalled();
    });
  });

  describe("deleteWorkspace", () => {
    test("deletes workspace, deletes files, and revalidates cache", async () => {
      const feedbackDirectoryAssignment = {
        feedbackDirectoryId: "feedback-directory-1",
        workspaceId: "p1",
      };
      vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValueOnce([
        feedbackDirectoryAssignment,
      ] as Awaited<ReturnType<typeof prisma.feedbackDirectoryWorkspace.findMany>>);
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(baseWorkspace));

      const result = await deleteWorkspace("p1");
      expect(result).toEqual(baseWorkspace);
      expect(requestEmailAuditErasureRequired).toHaveBeenCalledWith({ workspaceId: "p1" }, prisma);
      expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({ workspaceIds: ["p1"] });
      expect(reconcileFeedbackDirectoryRelationships).toHaveBeenCalledWith({
        assignments: [feedbackDirectoryAssignment],
      });
      // The workspace row is locked first, so a kit save naming its files serializes with the deletion.
      const [firstQuery] = vi.mocked(prisma.$queryRaw).mock.calls[0];
      expect((firstQuery as unknown as string[]).join("?")).toContain(
        'FROM "Workspace" WHERE "id" = ? FOR UPDATE'
      );
      // A surviving kit's file under the workspace stays, recorded for the storage route (`retainKitReferencedFiles`).
      expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledWith(
        baseWorkspace,
        new Set(["ws/public/kept.png"])
      );
    });

    test("deletes the kits the workspace leaves available nowhere and used by nothing, with their images", async () => {
      vi.mocked(prisma.brandKitWorkspace.findMany).mockResolvedValueOnce([
        { brandKitId: "kit-orphaned" },
        { brandKitId: "kit-in-use" },
      ] as never);
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(baseWorkspace));
      // The kits nothing uses any more, as the query's filter selects them.
      vi.mocked(prisma.brandKit.findMany).mockResolvedValueOnce([{ id: "kit-orphaned" }] as never);

      await deleteWorkspace("p1");

      expect(prisma.brandKit.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["kit-orphaned"] } } });
      expect(deleteBrandKitFilesBestEffort).toHaveBeenCalledWith("kit-orphaned");
      expect(deleteBrandKitFilesBestEffort).not.toHaveBeenCalledWith("kit-in-use");
    });

    test("deletes no kit when every kit selected for the workspace is still used", async () => {
      vi.mocked(prisma.brandKitWorkspace.findMany).mockResolvedValueOnce([
        { brandKitId: "kit-in-use" },
      ] as never);
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(baseWorkspace));
      vi.mocked(prisma.brandKit.findMany).mockResolvedValueOnce([]);

      await deleteWorkspace("p1");

      expect(prisma.brandKit.deleteMany).not.toHaveBeenCalled();
      expect(deleteBrandKitFilesBestEffort).not.toHaveBeenCalled();
    });

    test("keeps the workspace when email erasure cannot be requested", async () => {
      vi.mocked(requestEmailAuditErasureRequired).mockRejectedValueOnce(new Error("audit unavailable"));

      await expect(deleteWorkspace("p1")).rejects.toThrow("audit unavailable");

      expect(prisma.workspace.delete).not.toHaveBeenCalled();
    });

    // ENG-3197: this used to pass a hardcoded [] for the legacy prefixes, so files uploaded before
    // the workspace was migrated off its environment id survived the delete.
    test("passes the workspace's legacy environment prefix to storage cleanup", async () => {
      const migratedWorkspace = { ...baseWorkspace, legacyEnvironmentId: "env-1" };
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(migratedWorkspace));

      await deleteWorkspace("p1");

      expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledWith(migratedWorkspace, expect.any(Set));
    });

    test("selects legacyEnvironmentId off the deleted row", async () => {
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(baseWorkspace));

      await deleteWorkspace("p1");

      expect(prisma.workspace.delete).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({ legacyEnvironmentId: true }),
        })
      );
    });

    test("throws DatabaseError on Prisma error", async () => {
      const err = new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
        code: "P2001",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.workspace.delete).mockRejectedValueOnce(err);
      await expect(deleteWorkspace("p1")).rejects.toThrow(DatabaseError);
    });

    test("throws unknown error", async () => {
      vi.mocked(prisma.workspace.delete).mockRejectedValueOnce(new Error("fail"));
      await expect(deleteWorkspace("p1")).rejects.toThrow("fail");
    });

    test("deletes a workspace while another workspace remains", async () => {
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: "p1" }, { id: "p2" }]);
      vi.mocked(prisma.workspace.delete).mockResolvedValueOnce(toRow(baseWorkspace));

      await expect(deleteWorkspaceIfNotLast("p1", "org1")).resolves.toEqual(baseWorkspace);
    });

    test("does not delete the last workspace", async () => {
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: "p1" }]);

      await expect(deleteWorkspaceIfNotLast("p1", "org1")).rejects.toThrow(OperationNotAllowedError);
      expect(prisma.workspace.delete).not.toHaveBeenCalled();
    });
  });
});

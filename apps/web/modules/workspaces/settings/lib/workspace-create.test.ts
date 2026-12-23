import {
  BRAND_KIT_ORGANIZATION_LIMIT,
  DatabaseError,
  InvalidInputError,
  NEW_ORGANIZATION,
  OperationNotAllowedError,
  Prisma,
  ResourceNotFoundError,
  ValidationError,
  baseWorkspace,
  createWorkspace,
  expectNoFrdSideEffects,
  inherited,
  logger,
  mockOrgTeams,
  prisma,
  reconcileBrandKitRelationships,
  reconcileTeamWorkspaceRelationships,
  toRow,
} from "./__mocks__/workspace-fixtures";
import { beforeEach, describe, expect, test, vi } from "vitest";

describe("workspace lib", () => {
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
      expect(prisma.brandKit.update).not.toHaveBeenCalled();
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

    test("initializes the fresh kit and returns its saved styling and name", async () => {
      vi.mocked(prisma.brandKit.count).mockResolvedValueOnce(3);
      vi.mocked(prisma.workspace.create).mockResolvedValueOnce(toRow(baseWorkspace));
      const fresh = { id: baseWorkspace.defaultBrandKitId, name: "Workspace" };
      const styling = {
        allowStyleOverwrite: true,
        pageFont: true,
        brandColor: { light: "#2563eb" },
        buttonBgColor: { light: "#2563eb" },
        progressIndicatorBgColor: { light: "#2563eb" },
      };
      vi.mocked(prisma.brandKit.update, { partial: true }).mockResolvedValueOnce({ ...fresh, styling });

      await expect(createWorkspace("org1", { name: "Workspace" }, NEW_ORGANIZATION)).resolves.toEqual({
        ...baseWorkspace,
        styling,
        freshBrandKit: fresh,
      });
      expect(prisma.brandKit.update).toHaveBeenCalledWith({
        where: { id: baseWorkspace.defaultBrandKitId, organizationId: "org1" },
        data: { styling },
        select: { id: true, name: true, styling: true },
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
});

import { knownError } from "./__mocks__/kits-setup";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { projectBrandKitsAfterCommit } from "./authorization";
import { invalidateBrandKitCaches } from "./kit-cache";
import { BrandKitInUseError, BrandKitNotFoundError, BrandKitReplacementInvalidError } from "./kit-errors";
import {
  deleteBrandKitFilesBestEffort,
  moveKitFilesToSurveys,
  selectUnreferencedLegacyKitKeys,
} from "./kit-storage";
import { readUsage } from "./kit-usage";
import { deleteBrandKit } from "./kits";
import { moveWorkflowSteps } from "./workflow-usage";

const NO_USAGE = {
  surveys: [],
  surveyCount: 0,
  workflows: [],
  workflowCount: 0,
  popups: [],
  popupCount: 0,
  workspaces: [],
  isOrganizationDefault: false,
};

describe("deleteBrandKit", () => {
  const deletedRow = {
    name: "AEG",
    styling: { allowStyleOverwrite: true },
    logo: null,
    faviconUrl: null,
    linkPreviewImageUrl: null,
  };

  beforeEach(() => {
    vi.mocked(prisma.brandKit.findUniqueOrThrow).mockResolvedValue(deletedRow as never);
    vi.mocked(prisma.organization.count).mockResolvedValue(0);
    vi.mocked(readUsage).mockResolvedValue(NO_USAGE);
    vi.mocked(selectUnreferencedLegacyKitKeys).mockResolvedValue(["ws-1/public/logo.png"]);
  });

  test("deletes a kit nothing uses, its files with it, and answers what it was", async () => {
    expect(await deleteBrandKit("org-1", "kit-1")).toEqual({
      name: "AEG",
      styling: { allowStyleOverwrite: true },
      logo: null,
    });

    expect(prisma.brandKit.delete).toHaveBeenCalledWith({ where: { id: "kit-1" } });
    expect(moveKitFilesToSurveys).toHaveBeenCalledWith(prisma, {
      organizationId: "org-1",
      brandKitId: "kit-1",
    });
    expect(selectUnreferencedLegacyKitKeys).toHaveBeenCalledWith(prisma, {
      organizationId: "org-1",
      brandKitId: "kit-1",
      kit: deletedRow,
    });
    expect(deleteBrandKitFilesBestEffort).toHaveBeenCalledWith("kit-1", ["ws-1/public/logo.png"]);
    // Steps that don't count as use (archived workflows, older versions) go to their workspace's default.
    expect(moveWorkflowSteps).toHaveBeenCalledWith(prisma, {
      organizationId: "org-1",
      brandKitId: "kit-1",
      toBrandKitId: null,
    });
  });

  test("a kit of another organization is not found and nothing is deleted", async () => {
    prisma.$queryRaw.mockResolvedValue([]);

    await expect(deleteBrandKit("org-1", "kit-1")).rejects.toBeInstanceOf(BrandKitNotFoundError);
    expect(prisma.brandKit.delete).not.toHaveBeenCalled();
    expect(deleteBrandKitFilesBestEffort).not.toHaveBeenCalled();
  });

  test.each([
    { name: "the Organization default kit", usage: { ...NO_USAGE, isOrganizationDefault: true } },
    { name: "a kit surveys use", usage: { ...NO_USAGE, surveyCount: 2 } },
    { name: "a kit only a workflow uses", usage: { ...NO_USAGE, workflowCount: 1 } },
    {
      name: "a Workspace default kit",
      usage: { ...NO_USAGE, workspaces: [{ id: "ws-1", name: "Norway" }] },
    },
  ])("$name is in use, with what uses it, and nothing is deleted", async ({ usage }) => {
    vi.mocked(prisma.organization.count).mockResolvedValue(usage.isOrganizationDefault ? 1 : 0);
    vi.mocked(readUsage).mockResolvedValue(usage);

    const error = await deleteBrandKit("org-1", "kit-1").catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(BrandKitInUseError);
    expect((error as BrandKitInUseError).usage).toEqual(usage);
    expect(readUsage).toHaveBeenCalledWith(prisma, {
      organizationId: "org-1",
      brandKitId: "kit-1",
      isOrganizationDefault: usage.isOrganizationDefault,
    });
    expect(moveWorkflowSteps).not.toHaveBeenCalled();
    expect(prisma.brandKit.delete).not.toHaveBeenCalled();
  });

  test("a use landing after the check is refused by the foreign key, answered with the usage read again", async () => {
    vi.mocked(prisma.brandKit.delete).mockRejectedValue(knownError("P2003"));
    const usage = { ...NO_USAGE, surveyCount: 1, isOrganizationDefault: true };
    vi.mocked(readUsage).mockResolvedValueOnce(NO_USAGE).mockResolvedValueOnce(usage);
    vi.mocked(prisma.organization.count).mockResolvedValueOnce(0).mockResolvedValueOnce(1);

    const error = await deleteBrandKit("org-1", "kit-1").catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(BrandKitInUseError);
    expect((error as BrandKitInUseError).usage).toEqual(usage);
    expect(readUsage).toHaveBeenLastCalledWith(prisma, {
      organizationId: "org-1",
      brandKitId: "kit-1",
      isOrganizationDefault: true,
    });
    expect(deleteBrandKitFilesBestEffort).not.toHaveBeenCalled();
  });

  test("any other error is passed on", async () => {
    const error = knownError("P2025");
    vi.mocked(prisma.brandKit.delete).mockRejectedValue(error);

    await expect(deleteBrandKit("org-1", "kit-1")).rejects.toBe(error);
  });

  describe("with a replacement kit", () => {
    beforeEach(() => {
      prisma.$queryRaw.mockResolvedValue([{ id: "kit-1" }, { id: "kit-2" }]);
      vi.mocked(prisma.survey.groupBy).mockResolvedValue([
        { workspaceId: "ws-1" },
        { workspaceId: "ws-2" },
      ] as never);
      vi.mocked(prisma.workspace.findMany).mockResolvedValue([{ id: "ws-2" }, { id: "ws-3" }] as never);
      vi.mocked(prisma.brandKit.findUniqueOrThrow)
        .mockResolvedValueOnce(deletedRow as never)
        .mockResolvedValueOnce({ availability: "workspaces" } as never);
      vi.mocked(prisma.creative.groupBy).mockResolvedValue([{ workspaceId: "ws-1" }] as never);
      vi.mocked(prisma.survey.updateMany).mockResolvedValue({ count: 400 });
      vi.mocked(prisma.creative.updateMany).mockResolvedValue({ count: 3 });
      vi.mocked(prisma.workspace.updateMany).mockResolvedValue({ count: 2 });
      vi.mocked(prisma.organization.updateMany).mockResolvedValue({ count: 1 });
      vi.mocked(moveWorkflowSteps).mockResolvedValue({
        workflowIds: ["wf-1", "wf-2"],
        workspaceIds: ["ws-3", "ws-4"],
      });
    });

    test("moves the surveys, Workspace defaults and Organization default in one statement each, then deletes", async () => {
      const result = await deleteBrandKit("org-1", "kit-1", "kit-2");

      expect(result).toEqual({
        name: "AEG",
        styling: { allowStyleOverwrite: true },
        logo: null,
        replacement: {
          brandKitId: "kit-2",
          surveysMoved: 400,
          workflowsMoved: 2,
          workspacesMoved: 2,
          popupsMoved: 3,
          organizationDefaultMoved: true,
        },
      });
      expect(prisma.survey.updateMany).toHaveBeenCalledWith({
        where: { brandKitId: "kit-1" },
        data: { brandKitId: "kit-2" },
      });
      expect(prisma.creative.updateMany).toHaveBeenCalledWith({
        where: { brandKitId: "kit-1" },
        data: { brandKitId: "kit-2" },
      });
      expect(prisma.workspace.updateMany).toHaveBeenCalledWith({
        where: { defaultBrandKitId: "kit-1" },
        data: { defaultBrandKitId: "kit-2" },
      });
      expect(prisma.organization.updateMany).toHaveBeenCalledWith({
        where: { id: "org-1", defaultBrandKitId: "kit-1" },
        data: { defaultBrandKitId: "kit-2" },
      });
      expect(moveWorkflowSteps).toHaveBeenCalledWith(prisma, {
        organizationId: "org-1",
        brandKitId: "kit-1",
        toBrandKitId: "kit-2",
      });
      expect(readUsage).not.toHaveBeenCalled();
      expect(prisma.brandKit.delete).toHaveBeenCalledWith({ where: { id: "kit-1" } });
      expect(deleteBrandKitFilesBestEffort).toHaveBeenCalledWith("kit-1", ["ws-1/public/logo.png"]);
    });

    test("makes a kit available in selected workspaces available in every workspace that moved to it, and projects it", async () => {
      await deleteBrandKit("org-1", "kit-1", "kit-2");

      expect(prisma.brandKitWorkspace.createMany).toHaveBeenCalledWith({
        data: [
          { brandKitId: "kit-2", workspaceId: "ws-1" },
          { brandKitId: "kit-2", workspaceId: "ws-2" },
          { brandKitId: "kit-2", workspaceId: "ws-3" },
          { brandKitId: "kit-2", workspaceId: "ws-4" },
        ],
        skipDuplicates: true,
      });
      expect(projectBrandKitsAfterCommit).toHaveBeenCalledWith(["kit-2"]);
      expect(invalidateBrandKitCaches).toHaveBeenCalledWith("kit-2");
    });

    test("leaves the availability of a kit available in all workspaces alone, but drops its caches", async () => {
      vi.mocked(prisma.brandKit.findUniqueOrThrow)
        .mockReset()
        .mockResolvedValueOnce(deletedRow as never)
        .mockResolvedValueOnce({ availability: "all" } as never);

      await deleteBrandKit("org-1", "kit-1", "kit-2");

      expect(prisma.brandKitWorkspace.createMany).not.toHaveBeenCalled();
      expect(projectBrandKitsAfterCommit).not.toHaveBeenCalled();
      expect(invalidateBrandKitCaches).toHaveBeenCalledWith("kit-2");
    });

    test("locks both kits in id order, whichever is the replacement", async () => {
      await deleteBrandKit("org-1", "kit-2", "kit-1");

      const [strings, ...values] = prisma.$queryRaw.mock.calls[0] as unknown as [
        TemplateStringsArray,
        ...unknown[],
      ];
      expect(strings.join("?")).toMatch(/ORDER BY "id"\s+FOR UPDATE/);
      expect(JSON.stringify(values)).toContain("kit-2");
      expect(JSON.stringify(values)).toContain("kit-1");
    });

    test("a replacement of another organization is refused and nothing moves", async () => {
      prisma.$queryRaw.mockResolvedValue([{ id: "kit-1" }]);

      await expect(deleteBrandKit("org-1", "kit-1", "kit-other")).rejects.toBeInstanceOf(
        BrandKitReplacementInvalidError
      );
      expect(prisma.survey.updateMany).not.toHaveBeenCalled();
      expect(prisma.brandKit.delete).not.toHaveBeenCalled();
      expect(invalidateBrandKitCaches).not.toHaveBeenCalled();
    });

    test("the kit itself is not a replacement, and nothing is locked", async () => {
      await expect(deleteBrandKit("org-1", "kit-1", "kit-1")).rejects.toBeInstanceOf(
        BrandKitReplacementInvalidError
      );
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    test("an unknown deleted kit is not found", async () => {
      prisma.$queryRaw.mockResolvedValue([{ id: "kit-2" }]);

      await expect(deleteBrandKit("org-1", "kit-1", "kit-2")).rejects.toBeInstanceOf(BrandKitNotFoundError);
      expect(prisma.survey.updateMany).not.toHaveBeenCalled();
    });
  });
});

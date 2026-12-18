import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { BRAND_KIT_ORGANIZATION_LIMIT } from "../types";
import { projectBrandKitsAfterCommit } from "./authorization";
import { invalidateBrandKitCaches } from "./kit-cache";
import {
  BrandKitChangedError,
  BrandKitImageLocationError,
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitLimitReachedError,
  BrandKitNameRequiredError,
  BrandKitNameTakenError,
  BrandKitNotFoundError,
  BrandKitReplacementInvalidError,
  BrandKitsPlanRequiredError,
} from "./kit-errors";
import {
  deleteBrandKitFilesBestEffort,
  moveKitFilesToSurveys,
  selectUnreferencedLegacyKitKeys,
} from "./kit-storage";
import { readUsage, writeAvailability } from "./kit-usage";
import {
  createBrandKit,
  deleteBrandKit,
  getBrandKit,
  getBrandKitOrganizationId,
  listBrandKitDetails,
  listBrandKits,
  updateBrandKit,
} from "./kits";
import { countBrandKitWorkflows, moveWorkflowSteps } from "./workflow-usage";

/**
 * Kit CRUD against a mocked Prisma: what each function answers and which rule error it throws. The CSS
 * half of a save spends one unit of the saver's custom CSS budget per save that edits the CSS, whichever
 * pass first sees the edit; the budget (`applyRateLimit`) and the plan are the mocked boundaries, the CSS
 * resolver and processor are real. The rows a write leaves and the locks are covered against PostgreSQL
 * (`kits.integration.test.ts`).
 */

vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));
vi.mock("@/modules/custom-css/lib/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/custom-css/lib/access")>()),
  getCustomCssPlanAllowed: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("./authorization", () => ({ projectBrandKitsAfterCommit: vi.fn() }));
vi.mock("./kit-cache", () => ({ invalidateBrandKitCaches: vi.fn() }));
vi.mock("./kit-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./kit-storage")>()),
  deleteBrandKitFilesBestEffort: vi.fn(),
  moveKitFilesToSurveys: vi.fn(),
  selectUnreferencedLegacyKitKeys: vi.fn(),
}));
vi.mock("./kit-usage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./kit-usage")>()),
  readUsage: vi.fn(),
  writeAvailability: vi.fn(),
}));
// The JSONB workflow queries run against real PostgreSQL in workflow-usage.integration.test.ts.
vi.mock("./workflow-usage", () => ({
  countBrandKitWorkflows: vi.fn(() => Promise.resolve(new Map())),
  moveWorkflowSteps: vi.fn(() => Promise.resolve({ workflowIds: [], workspaceIds: [] })),
}));

const css = (light: string) => ({
  light: { source: light, compiled: light },
  dark: null,
  processorVersion: 1,
});

const detailRow = (customCss: ReturnType<typeof css>) => ({
  id: "kit-1",
  name: "AEG",
  styling: { allowStyleOverwrite: true },
  logo: null,
  faviconUrl: null,
  availability: "all",
  defaultForOrganization: null,
  defaultForWorkspaces: [],
  _count: { surveys: 0, creatives: 0 },
  workspaces: [],
  customCss,
  linkPreviewImageUrl: null,
  logoPlacement: "topLeft",
  updatedAt: new Date("2026-12-01T00:00:00Z"),
});

/** The kit holds `ahead` when the save reads it outside the lock, and `locked` once it holds the lock. */
const stored = (ahead: string, locked: string) => {
  vi.mocked(prisma.brandKit.findFirst).mockResolvedValue({ customCss: css(ahead) } as never);
  vi.mocked(prisma.brandKit.findUniqueOrThrow).mockResolvedValue(detailRow(css(locked)) as never);
  vi.mocked(prisma.brandKit.update).mockResolvedValue(detailRow(css(locked)) as never);
};

/** The budget units spent, as the principal each one was charged to. */
const budgetSpent = () =>
  vi.mocked(applyRateLimit).mock.calls.map(([config, principal]) => {
    expect(config).toBe(rateLimitConfigs.api.v3CustomCss);
    return principal;
  });

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$transaction.mockImplementation(async (callback) =>
    typeof callback === "function" ? callback(prisma) : []
  );
  prisma.$queryRaw.mockResolvedValue([{ id: "kit-1" }]);
  vi.mocked(applyRateLimit).mockResolvedValue(undefined as never);
});

const save = (light: string) =>
  updateBrandKit({
    organizationId: "org-1",
    brandKitId: "kit-1",
    customCss: { light, dark: null },
    principal: "user-1",
  });

describe("updateBrandKit CSS budget", () => {
  // The save reads `ahead` outside the lock and `locked` under it (see `stored`).
  test.each([
    { name: "an edit first seen when re-resolving under the lock", ahead: "a{}", locked: "b{}" },
    { name: "an edit re-resolved after a concurrent change", ahead: "x{}", locked: "y{}" },
    { name: "an edit when nothing changed in between", ahead: "x{}", locked: "x{}" },
  ])("$name spends the budget once", async ({ ahead, locked }) => {
    stored(ahead, locked);

    await save("a{}");

    expect(budgetSpent()).toEqual(["user-1"]);
  });

  test("re-sending the stored CSS spends nothing", async () => {
    stored("a{}", "a{}");

    await save("a{}");

    expect(budgetSpent()).toEqual([]);
  });
});

const UPDATED_AT = new Date("2026-12-01T00:00:00Z");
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
const knownError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError("database error", { code, clientVersion: "test" });

describe("reading kits", () => {
  test("lists the organization's kits by name as summaries", async () => {
    vi.mocked(prisma.brandKit.findMany).mockResolvedValue([
      {
        ...detailRow(css("a{}")),
        defaultForOrganization: { id: "org-1" },
        _count: { surveys: 3, creatives: 0 },
      },
    ] as never);
    vi.mocked(countBrandKitWorkflows).mockResolvedValueOnce(new Map([["kit-1", 2]]));

    expect(await listBrandKits("org-1")).toEqual([
      {
        id: "kit-1",
        name: "AEG",
        styling: { allowStyleOverwrite: true },
        logo: null,
        faviconUrl: null,
        availability: "all",
        isOrganizationDefault: true,
        defaultForWorkspaces: [],
        surveyCount: 3,
        workflowCount: 2,
        popupCount: 0,
      },
    ]);
    // One workflow count for the organization's kits, not one per kit.
    expect(countBrandKitWorkflows).toHaveBeenCalledTimes(1);
    expect(countBrandKitWorkflows).toHaveBeenCalledWith(prisma, "org-1");
    expect(vi.mocked(prisma.brandKit.findMany).mock.calls[0][0]).toMatchObject({
      where: { organizationId: "org-1" },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  });

  test("a page reads one kit past its limit to answer whether more follow, after the cursor's name", async () => {
    vi.mocked(prisma.brandKit.findMany).mockResolvedValue([
      { ...detailRow(css("a{}")), id: "kit-1", name: "AEG" },
      { ...detailRow(css("a{}")), id: "kit-2", name: "Zanussi" },
    ] as never);

    const page = await listBrandKitDetails("org-1", { limit: 1, afterName: "A" });

    expect(page.hasMore).toBe(true);
    expect(page.kits.map((kit) => kit.id)).toEqual(["kit-1"]);
    expect(vi.mocked(prisma.brandKit.findMany).mock.calls[0][0]).toMatchObject({
      where: { organizationId: "org-1", name: { gt: "A" } },
      take: 2,
    });
  });

  test("the last page says no more follow", async () => {
    vi.mocked(prisma.brandKit.findMany).mockResolvedValue([detailRow(css("a{}"))] as never);

    expect((await listBrandKitDetails("org-1", { limit: 1 })).hasMore).toBe(false);
  });

  test("a kit available in selected workspaces lists them; its CSS reads as source", async () => {
    vi.mocked(prisma.brandKit.findFirst).mockResolvedValue({
      ...detailRow(css("a{}")),
      availability: "workspaces",
      workspaces: [{ workspaceId: "ws-1" }, { workspaceId: "ws-2" }],
    } as never);

    const kit = await getBrandKit("org-1", "kit-1");

    expect(kit).toMatchObject({
      availability: "workspaces",
      availableWorkspaceIds: ["ws-1", "ws-2"],
      customCss: { light: "a{}", dark: null },
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(prisma.brandKit.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "kit-1", organizationId: "org-1" } })
    );
  });

  test("a kit available everywhere lists no workspace ids, even with stale selections", async () => {
    vi.mocked(prisma.brandKit.findFirst).mockResolvedValue({
      ...detailRow(css("a{}")),
      workspaces: [{ workspaceId: "ws-1" }],
    } as never);

    expect((await getBrandKit("org-1", "kit-1"))?.availableWorkspaceIds).toEqual([]);
  });

  test("a kit of another organization is null", async () => {
    vi.mocked(prisma.brandKit.findFirst).mockResolvedValue(null);

    expect(await getBrandKit("org-1", "kit-1")).toBeNull();
  });

  test("a kit's organization, or null for an unknown kit", async () => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValueOnce({ organizationId: "org-1" } as never);
    expect(await getBrandKitOrganizationId("kit-1")).toBe("org-1");

    vi.mocked(prisma.brandKit.findUnique).mockResolvedValueOnce(null);
    expect(await getBrandKitOrganizationId("kit-x")).toBeNull();
  });
});

describe("createBrandKit", () => {
  const create = (overrides: { name?: string; isMultipleKitsAllowed?: boolean } = {}) =>
    createBrandKit({ organizationId: "org-1", name: "  AEG  ", isMultipleKitsAllowed: true, ...overrides });

  beforeEach(() => {
    prisma.$queryRaw.mockResolvedValue([{ whitelabel: { faviconUrl: "https://cdn.example.com/f.ico" } }]);
    vi.mocked(prisma.brandKit.count).mockResolvedValue(1);
    vi.mocked(prisma.brandKit.create).mockResolvedValue({ id: "kit-new" } as never);
  });

  test("creates a trimmed kit, available everywhere, with the whitelabel favicon, and projects it", async () => {
    expect(await create()).toEqual({ id: "kit-new" });

    expect(prisma.brandKit.create).toHaveBeenCalledWith({
      data: {
        organizationId: "org-1",
        name: "AEG",
        styling: { allowStyleOverwrite: true, pageFont: true },
        faviconUrl: "https://cdn.example.com/f.ico",
        availability: "all",
      },
      select: { id: true },
    });
    expect(projectBrandKitsAfterCommit).toHaveBeenCalledWith(["kit-new"]);
  });

  test("an organization without a whitelabel favicon creates a kit without one", async () => {
    prisma.$queryRaw.mockResolvedValue([{ whitelabel: null }]);

    await create();

    expect(vi.mocked(prisma.brandKit.create).mock.calls[0][0].data).toMatchObject({ faviconUrl: null });
  });

  test("the first kit needs no plan", async () => {
    vi.mocked(prisma.brandKit.count).mockResolvedValue(0);

    expect(await create({ isMultipleKitsAllowed: false })).toEqual({ id: "kit-new" });
  });

  test.each([
    { name: "a blank name", input: { name: "   " }, error: BrandKitNameRequiredError },
    {
      name: "a second kit without the plan",
      input: { isMultipleKitsAllowed: false },
      error: BrandKitsPlanRequiredError,
    },
  ])("$name is refused and nothing is created", async ({ input, error }) => {
    await expect(create(input)).rejects.toBeInstanceOf(error);
    expect(prisma.brandKit.create).not.toHaveBeenCalled();
    expect(projectBrandKitsAfterCommit).not.toHaveBeenCalled();
  });

  test("an unknown organization is not found", async () => {
    prisma.$queryRaw.mockResolvedValue([]);

    await expect(create()).rejects.toBeInstanceOf(BrandKitNotFoundError);
  });

  test("an organization at the limit is refused with the count and the limit", async () => {
    vi.mocked(prisma.brandKit.count).mockResolvedValue(BRAND_KIT_ORGANIZATION_LIMIT);

    const error = await create().catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(BrandKitLimitReachedError);
    expect(error).toMatchObject({ count: BRAND_KIT_ORGANIZATION_LIMIT, limit: BRAND_KIT_ORGANIZATION_LIMIT });
    expect(prisma.brandKit.create).not.toHaveBeenCalled();
  });

  test("a name the organization already has is refused as taken", async () => {
    vi.mocked(prisma.brandKit.create).mockRejectedValue(knownError("P2002"));

    await expect(create()).rejects.toBeInstanceOf(BrandKitNameTakenError);
    expect(projectBrandKitsAfterCommit).not.toHaveBeenCalled();
  });

  test("any other database error is passed on", async () => {
    const error = knownError("P2003");
    vi.mocked(prisma.brandKit.create).mockRejectedValue(error);

    await expect(create()).rejects.toBe(error);
  });
});

describe("updateBrandKit", () => {
  const before = { ...detailRow(css("a{}")), updatedAt: UPDATED_AT };

  beforeEach(() => {
    vi.mocked(prisma.brandKit.findUniqueOrThrow).mockResolvedValue(before as never);
    vi.mocked(prisma.brandKit.update).mockImplementation((({ data }: { data: object }) =>
      Promise.resolve({
        ...before,
        ...data,
      })) as never);
  });

  test("writes only the fields given, trimmed, and answers the kit before and after", async () => {
    const result = await updateBrandKit({
      organizationId: "org-1",
      brandKitId: "kit-1",
      expectedUpdatedAt: UPDATED_AT,
      name: " Electrolux ",
      logo: null,
      logoPlacement: "topCenter",
    });

    expect(vi.mocked(prisma.brandKit.update).mock.calls[0][0].data).toEqual({
      name: "Electrolux",
      logo: Prisma.DbNull,
      logoPlacement: "topCenter",
    });
    expect(result.previous.name).toBe("AEG");
    expect(result.kit.name).toBe("Electrolux");
    expect(result.customCssWarnings).toEqual([]);
    expect(writeAvailability).not.toHaveBeenCalled();
    expect(projectBrandKitsAfterCommit).not.toHaveBeenCalled();
    expect(invalidateBrandKitCaches).toHaveBeenCalledWith("kit-1");
  });

  test("a new availability is written under the lock and projected after the commit", async () => {
    const availability = { type: "workspaces" as const, workspaceIds: ["ws-1"] };

    await updateBrandKit({ organizationId: "org-1", brandKitId: "kit-1", availability });

    expect(writeAvailability).toHaveBeenCalledWith(prisma, {
      organizationId: "org-1",
      brandKitId: "kit-1",
      current: "all",
      next: availability,
    });
    expect(vi.mocked(prisma.brandKit.update).mock.calls[0][0].data).toEqual({ availability: "workspaces" });
    expect(projectBrandKitsAfterCommit).toHaveBeenCalledWith(["kit-1"]);
  });

  test("a kit changed since the caller's read is refused and nothing is written", async () => {
    await expect(
      updateBrandKit({
        organizationId: "org-1",
        brandKitId: "kit-1",
        expectedUpdatedAt: new Date("2026-11-30T00:00:00Z"),
        name: "Electrolux",
      })
    ).rejects.toBeInstanceOf(BrandKitChangedError);
    expect(prisma.brandKit.update).not.toHaveBeenCalled();
  });

  test("a new favicon needs remove-branding", async () => {
    const update = {
      organizationId: "org-1",
      brandKitId: "kit-1",
      faviconUrl: "https://cdn.example.com/f.ico",
    };

    await expect(updateBrandKit(update)).rejects.toBeInstanceOf(BrandKitImagesPlanRequiredError);
    expect(prisma.brandKit.update).not.toHaveBeenCalled();

    await updateBrandKit({ ...update, isRemoveBrandingAllowed: true });
    expect(vi.mocked(prisma.brandKit.update).mock.calls[0][0].data).toEqual({
      faviconUrl: "https://cdn.example.com/f.ico",
    });
  });

  // CodeRabbit 4765585426: a save naming a workspace's file locks that workspace's row before the kit, so
  // it serializes with the workspace's deletion; a file of no workspace of the organization is refused.
  test("a new image of no workspace of the organization is refused naming the field", async () => {
    const update = { organizationId: "org-1", brandKitId: "kit-1", isRemoveBrandingAllowed: true };
    prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: "kit-1" }]);

    await expect(
      updateBrandKit({ ...update, linkPreviewImageUrl: "/storage/ws-other/public/preview.png" })
    ).rejects.toEqual(new BrandKitImageLocationError("linkPreviewImageUrl"));
    expect(prisma.brandKit.update).not.toHaveBeenCalled();
  });

  test("a file of a workspace of the organization is saved, its row locked before the kit's", async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([{ id: "ws-1", legacyEnvironmentId: null }])
      .mockResolvedValueOnce([{ id: "kit-1" }]);

    await updateBrandKit({
      organizationId: "org-1",
      brandKitId: "kit-1",
      isRemoveBrandingAllowed: true,
      faviconUrl: "/storage/ws-1/public/favicon.ico",
    });

    const [workspaceLock, kitLock] = prisma.$queryRaw.mock.calls.map(([strings]) =>
      (strings as unknown as string[]).join("?")
    );
    expect(workspaceLock).toContain('FROM "Workspace"');
    expect(kitLock).toContain('FROM "BrandKit"');
    expect(vi.mocked(prisma.brandKit.update).mock.calls[0][0].data).toEqual({
      faviconUrl: "/storage/ws-1/public/favicon.ico",
    });
  });

  test("the kit's own uploads are saved without locking a workspace", async () => {
    const update = { organizationId: "org-1", brandKitId: "kit-1", isRemoveBrandingAllowed: true };

    await updateBrandKit({ ...update, linkPreviewImageUrl: "/storage/kit-1/public/preview.png" });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.brandKit.update).mock.calls[0][0].data).toEqual({
      linkPreviewImageUrl: "/storage/kit-1/public/preview.png",
    });
  });

  test("an upgraded kit's stored logo under its workspace stays valid when saved unchanged", async () => {
    const logo = { url: "/storage/ws-1/public/logo.png", bgColor: "#ffffff" };
    vi.mocked(prisma.brandKit.findUniqueOrThrow).mockResolvedValue({ ...before, logo } as never);

    await updateBrandKit({ organizationId: "org-1", brandKitId: "kit-1", logo });

    expect(vi.mocked(prisma.brandKit.update).mock.calls[0][0].data).toEqual({ logo });
  });

  test("a kit of another organization is not found, before and under the lock", async () => {
    vi.mocked(prisma.brandKit.findFirst).mockResolvedValue(null);
    await expect(
      updateBrandKit({ organizationId: "org-1", brandKitId: "kit-1", customCss: null })
    ).rejects.toBeInstanceOf(BrandKitNotFoundError);

    prisma.$queryRaw.mockResolvedValue([]);
    await expect(
      updateBrandKit({ organizationId: "org-1", brandKitId: "kit-1", name: "Electrolux" })
    ).rejects.toBeInstanceOf(BrandKitNotFoundError);
    expect(prisma.brandKit.update).not.toHaveBeenCalled();
  });

  test("a name the organization already has is refused as taken", async () => {
    vi.mocked(prisma.brandKit.update).mockRejectedValue(knownError("P2002"));

    await expect(
      updateBrandKit({ organizationId: "org-1", brandKitId: "kit-1", name: "Electrolux" })
    ).rejects.toBeInstanceOf(BrandKitNameTakenError);
    expect(invalidateBrandKitCaches).not.toHaveBeenCalled();
  });

  test("any other error is passed on", async () => {
    const error = new Error("connection lost");
    vi.mocked(prisma.brandKit.update).mockRejectedValue(error);

    await expect(
      updateBrandKit({ organizationId: "org-1", brandKitId: "kit-1", name: "Electrolux" })
    ).rejects.toBe(error);
  });
});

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

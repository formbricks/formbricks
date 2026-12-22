import { knownError } from "./__mocks__/kits-setup";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { ZWorkspaceStyling } from "@formbricks/types/workspace";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { BRAND_KIT_ORGANIZATION_LIMIT } from "../types";
import { projectBrandKitsAfterCommit } from "./authorization";
import { getKitContrastWarnings } from "./contrast";
import { toFormStyling } from "./editor-form";
import { invalidateBrandKitCaches } from "./kit-cache";
import {
  BrandKitChangedError,
  BrandKitImageLocationError,
  BrandKitImagesPlanRequiredError,
  BrandKitLimitReachedError,
  BrandKitNameRequiredError,
  BrandKitNameTakenError,
  BrandKitNotFoundError,
  BrandKitsPlanRequiredError,
} from "./kit-errors";
import { writeAvailability } from "./kit-usage";
import {
  createBrandKit,
  getBrandKit,
  getBrandKitOrganizationId,
  listBrandKitDetails,
  listBrandKits,
  updateBrandKit,
} from "./kits";
import { countBrandKitWorkflows } from "./workflow-usage";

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

const save = (light: string) =>
  updateBrandKit({
    organizationId: "org-1",
    brandKitId: "kit-1",
    customCss: { light, dark: null },
    principal: "user-1",
  });

const UPDATED_AT = new Date("2026-12-01T00:00:00Z");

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

  test("a new kit opens without contrast warnings in Light or Dark", async () => {
    await create();

    const styling = ZWorkspaceStyling.parse(vi.mocked(prisma.brandKit.create).mock.calls[0][0].data.styling);
    expect(getKitContrastWarnings(toFormStyling(styling))).toEqual([]);
  });

  test("creates a trimmed kit, available everywhere, with the whitelabel favicon, and projects it", async () => {
    expect(await create()).toEqual({ id: "kit-new" });

    expect(prisma.brandKit.create).toHaveBeenCalledWith({
      data: {
        organizationId: "org-1",
        name: "AEG",
        styling: {
          allowStyleOverwrite: true,
          pageFont: true,
          brandColor: { light: "#2563eb" },
          buttonBgColor: { light: "#2563eb" },
          progressIndicatorBgColor: { light: "#2563eb" },
        },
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

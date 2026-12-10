import { beforeEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { CUSTOM_CSS_PROCESSOR_VERSION } from "@/modules/custom-css/processor";
import { DefaultBrandKitOwnerChangedError } from "./kit-errors";
import {
  getBrandKitDeliveredCss,
  getSurveyBrandKit,
  getSurveyBrandKitLook,
  getWorkspaceDefaultBrandKit,
  listUsableBrandKitLooks,
  setWorkspaceDefaultBrandKit,
} from "./service";

const mocks = vi.hoisted(() => ({ listUsableBrandKits: vi.fn(), cacheDel: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("./authorization", () => ({ listUsableBrandKits: mocks.listUsableBrandKits }));
// The in-transaction availability check runs against real PostgreSQL in kit-use.integration.test.ts.
vi.mock("./kit-use", () => ({ lockBrandKitForUse: vi.fn() }));
vi.mock("@/lib/cache", () => ({ cache: { del: mocks.cacheDel } }));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn() } }));
vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    workspace: { findUnique: vi.fn(), updateMany: vi.fn() },
    survey: { findUnique: vi.fn() },
    brandKit: { findMany: vi.fn(), findUnique: vi.fn() },
  },
}));

const ACTOR = { type: "user", id: "cluser1111111111111111111" } as const;
const WORKSPACE_ID = "clwork1111111111111111111";
const AEG_ID = "clkitaeg11111111111111111";
const PRO_ID = "clkitpro11111111111111111";
const READ_AT = new Date("2026-12-01T10:00:00.000Z");
/** The workspace row as `setWorkspaceDefaultBrandKit` reads it, locked. */
const STORED = { organizationId: "clorg11111111111111111111", defaultBrandKitId: AEG_ID, updatedAt: READ_AT };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.$transaction).mockImplementation((async (callback: (tx: unknown) => unknown) =>
    callback(prisma)) as never);
  mocks.listUsableBrandKits.mockResolvedValue([
    { id: AEG_ID, name: "AEG" },
    { id: PRO_ID, name: "Electrolux Professional" },
  ]);
  vi.mocked(prisma.workspace.findUnique).mockResolvedValue({ defaultBrandKitId: PRO_ID } as never);
  vi.mocked(prisma.brandKit.findMany).mockResolvedValue([
    // Out of order, as the database may answer.
    {
      id: PRO_ID,
      styling: { allowStyleOverwrite: false },
      logo: null,
      email: {
        logo: { type: "custom", url: "https://cdn.example.com/pro-email.png" },
        brand: "#0F766E",
        styleSurveyEmails: false,
      },
    },
    {
      id: AEG_ID,
      styling: { allowStyleOverwrite: true, roundness: "8px; } body { display: none" },
      logo: { url: "https://cdn.example.com/aeg.png" },
      email: null,
    },
  ] as never);
});

describe("listUsableBrandKitLooks", () => {
  test("gives each usable kit its look, in name order, and flags the Workspace default kit", async () => {
    const kits = await listUsableBrandKitLooks({ actor: ACTOR, workspaceId: WORKSPACE_ID });

    expect(kits).toEqual([
      {
        id: AEG_ID,
        name: "AEG",
        // A stored value that could add CSS is dropped, as for every theme that reaches a preview.
        styling: { allowStyleOverwrite: true, roundness: undefined },
        logo: { url: "https://cdn.example.com/aeg.png" },
        // The logo its emails show (a Send email step's kit picker): here it follows the survey logo.
        emailLogoUrl: "https://cdn.example.com/aeg.png",
        // Its resolved main email colors: all follow the defaults here.
        emailLook: {
          brand: "#1e40af",
          brandText: "#ffffff",
          cardBackground: "#ffffff",
          canvasBackground: "#e2e8f0",
        },
        // Whether its survey emails use the style: no choice stored is on.
        styleSurveyEmails: true,
        isWorkspaceDefault: false,
      },
      {
        id: PRO_ID,
        name: "Electrolux Professional",
        styling: { allowStyleOverwrite: false },
        logo: null,
        emailLogoUrl: "https://cdn.example.com/pro-email.png",
        emailLook: {
          brand: "#0f766e",
          brandText: "#ffffff",
          cardBackground: "#ffffff",
          canvasBackground: "#e2e8f0",
        },
        styleSurveyEmails: false,
        isWorkspaceDefault: true,
      },
    ]);
    expect(mocks.listUsableBrandKits).toHaveBeenCalledWith({ actor: ACTOR, workspaceId: WORKSPACE_ID });
  });

  test("reads no look when the caller may use no kit", async () => {
    mocks.listUsableBrandKits.mockResolvedValue([]);

    expect(await listUsableBrandKitLooks({ actor: ACTOR, workspaceId: WORKSPACE_ID })).toEqual([]);
    expect(prisma.brandKit.findMany).not.toHaveBeenCalled();
  });
});

describe("setWorkspaceDefaultBrandKit", () => {
  test("makes the kit the workspace default, says which kit it replaced, and drops the SDK state cache", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([STORED]);
    vi.mocked(prisma.workspace.updateMany).mockResolvedValue({ count: 1 });
    mocks.cacheDel.mockResolvedValue({ ok: true });

    expect(await setWorkspaceDefaultBrandKit(WORKSPACE_ID, PRO_ID)).toEqual({
      organizationId: "clorg11111111111111111111",
      previousBrandKitId: AEG_ID,
    });
    expect(prisma.workspace.updateMany).toHaveBeenCalledWith({
      where: { id: WORKSPACE_ID },
      data: { defaultBrandKitId: PRO_ID },
    });
    // The SDK's `workspaceSettings` carry the Workspace default kit's theme and CSS.
    expect(mocks.cacheDel).toHaveBeenCalledWith([createCacheKey.workspace.state(WORKSPACE_ID)]);
  });

  // Two concurrent changes reporting the right replaced kit is proven against PostgreSQL in
  // workspace-default-kit.integration.test.ts.

  test("throws for an unknown workspace, writing nothing", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);

    await expect(setWorkspaceDefaultBrandKit(WORKSPACE_ID, PRO_ID)).rejects.toThrow("Workspace");
    expect(prisma.workspace.updateMany).not.toHaveBeenCalled();
  });

  describe("with an expectedUpdatedAt precondition", () => {
    const LATER = new Date("2026-12-01T10:05:00.000Z");
    beforeEach(() => {
      vi.mocked(prisma.$queryRaw).mockResolvedValue([STORED]);
      vi.mocked(prisma.workspace.updateMany).mockResolvedValue({ count: 1 });
      mocks.cacheDel.mockResolvedValue({ ok: true });
    });

    test("writes only while the workspace is as read", async () => {
      await setWorkspaceDefaultBrandKit(WORKSPACE_ID, PRO_ID, new Date(READ_AT));

      expect(prisma.workspace.updateMany).toHaveBeenCalledWith({
        where: { id: WORKSPACE_ID, updatedAt: new Date(READ_AT) },
        data: { defaultBrandKitId: PRO_ID },
      });
    });

    test("a workspace changed before the read in this request throws, writing nothing", async () => {
      const write = setWorkspaceDefaultBrandKit(WORKSPACE_ID, PRO_ID, LATER);

      await expect(write).rejects.toBeInstanceOf(DefaultBrandKitOwnerChangedError);
      await expect(write).rejects.toMatchObject({
        owner: "workspace",
        expectedUpdatedAt: LATER,
        currentUpdatedAt: READ_AT,
      });
      expect(prisma.workspace.updateMany).not.toHaveBeenCalled();
    });

    test("a write that lands between the read and the update throws with the new updatedAt", async () => {
      vi.mocked(prisma.workspace.findUnique).mockResolvedValueOnce({ updatedAt: LATER } as never);
      vi.mocked(prisma.workspace.updateMany).mockResolvedValue({ count: 0 });

      await expect(setWorkspaceDefaultBrandKit(WORKSPACE_ID, PRO_ID, READ_AT)).rejects.toMatchObject({
        currentUpdatedAt: LATER,
      });
      expect(mocks.cacheDel).not.toHaveBeenCalled();
    });
  });
});

describe("setWorkspaceDefaultBrandKit cache invalidation", () => {
  beforeEach(() => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([STORED]);
    vi.mocked(prisma.workspace.updateMany).mockResolvedValue({ count: 1 });
  });

  test.each([
    { name: "a failed invalidation", del: () => mocks.cacheDel.mockResolvedValue({ ok: false }) },
    { name: "a throwing invalidation", del: () => mocks.cacheDel.mockRejectedValue(new Error("down")) },
  ])("$name only warns: the change is saved", async ({ del }) => {
    del();

    expect(await setWorkspaceDefaultBrandKit(WORKSPACE_ID, PRO_ID)).toEqual({
      organizationId: STORED.organizationId,
      previousBrandKitId: AEG_ID,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE_ID }),
      "Could not invalidate the workspace state after a kit change"
    );
  });

  test("an unknown workspace at the write throws, though it was read under the lock", async () => {
    vi.mocked(prisma.workspace.updateMany).mockResolvedValue({ count: 0 });
    vi.mocked(prisma.workspace.findUnique).mockResolvedValueOnce(null);

    await expect(setWorkspaceDefaultBrandKit(WORKSPACE_ID, PRO_ID)).rejects.toBeInstanceOf(
      ResourceNotFoundError
    );
  });
});

const KIT_ROW = {
  id: AEG_ID,
  name: "AEG",
  styling: {
    allowStyleOverwrite: true,
    roundness: "8px; } body { display: none",
    brandColor: { light: "#000" },
  },
  logo: { url: "https://cdn.example.com/aeg.png" },
  logoPlacement: "topLeft",
};

describe("a survey's kit", () => {
  test("the look is the survey's kit as stored", async () => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({ brandKit: KIT_ROW } as never);

    expect(await getSurveyBrandKitLook("survey-1")).toBe(KIT_ROW);
  });

  test.each([
    { name: "getSurveyBrandKitLook", read: getSurveyBrandKitLook },
    { name: "getSurveyBrandKit", read: getSurveyBrandKit },
  ])("$name throws for an unknown survey", async ({ read }) => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValue(null);

    await expect(read("survey-1")).rejects.toBeInstanceOf(ResourceNotFoundError);
  });

  test("the editor's kit drops unsafe theme values, keeps its CSS, and flags the Workspace default kit", async () => {
    const customCss = { light: { source: "a{}", compiled: "a{}" } };
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({
      workspace: { defaultBrandKitId: AEG_ID },
      brandKit: { ...KIT_ROW, customCss, email: null },
    } as never);

    expect(await getSurveyBrandKit("survey-1")).toEqual({
      id: AEG_ID,
      name: "AEG",
      styling: { allowStyleOverwrite: true, roundness: undefined, brandColor: { light: "#000" } },
      logo: KIT_ROW.logo,
      logoPlacement: "topLeft",
      isWorkspaceDefault: true,
      styleSurveyEmails: true,
      customCss,
    });
  });

  test("the editor's kit says when it keeps its survey emails in Formbricks' look", async () => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({
      workspace: { defaultBrandKitId: AEG_ID },
      brandKit: { ...KIT_ROW, customCss: null, email: { styleSurveyEmails: false } },
    } as never);

    expect((await getSurveyBrandKit("survey-1")).styleSurveyEmails).toBe(false);
  });

  test("a survey's kit that is not the workspace's default is not flagged", async () => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({
      workspace: { defaultBrandKitId: PRO_ID },
      brandKit: { ...KIT_ROW, customCss: null },
    } as never);

    expect((await getSurveyBrandKit("survey-1")).isWorkspaceDefault).toBe(false);
  });
});

describe("getWorkspaceDefaultBrandKit", () => {
  test("answers the workspace's default kit, flagged, without unsafe theme values", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({ defaultBrandKit: KIT_ROW } as never);

    expect(await getWorkspaceDefaultBrandKit(WORKSPACE_ID)).toEqual({
      id: AEG_ID,
      name: "AEG",
      styling: { allowStyleOverwrite: true, roundness: undefined, brandColor: { light: "#000" } },
      logo: KIT_ROW.logo,
      logoPlacement: "topLeft",
      isWorkspaceDefault: true,
    });
  });

  test("throws for an unknown workspace", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);

    await expect(getWorkspaceDefaultBrandKit(WORKSPACE_ID)).rejects.toBeInstanceOf(ResourceNotFoundError);
  });
});

describe("getBrandKitDeliveredCss", () => {
  test("delivers the kit's compiled CSS, never its source", async () => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue({
      customCss: {
        light: { source: "/* source */ a{}", compiled: "a{}" },
        dark: null,
        processorVersion: CUSTOM_CSS_PROCESSOR_VERSION,
      },
    } as never);

    expect(await getBrandKitDeliveredCss(AEG_ID)).toEqual({ light: "a{}" });
  });

  test.each([
    { name: "an unknown kit", row: null },
    { name: "a kit without CSS", row: { customCss: null } },
  ])("$name delivers nothing", async ({ row }) => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue(row as never);

    expect(await getBrandKitDeliveredCss(AEG_ID)).toBeUndefined();
  });
});

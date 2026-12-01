import { beforeEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { listUsableBrandKitLooks, setWorkspaceDefaultBrandKit } from "./service";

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
    workspace: { findUnique: vi.fn(), update: vi.fn() },
    brandKit: { findMany: vi.fn() },
  },
}));

const ACTOR = { type: "user", id: "cluser1111111111111111111" } as const;
const WORKSPACE_ID = "clwork1111111111111111111";
const AEG_ID = "clkitaeg11111111111111111";
const PRO_ID = "clkitpro11111111111111111";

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
    { id: PRO_ID, styling: { allowStyleOverwrite: false }, logo: null },
    {
      id: AEG_ID,
      styling: { allowStyleOverwrite: true, roundness: "8px; } body { display: none" },
      logo: { url: "https://cdn.example.com/aeg.png" },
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
        isWorkspaceDefault: false,
      },
      {
        id: PRO_ID,
        name: "Electrolux Professional",
        styling: { allowStyleOverwrite: false },
        logo: null,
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
    vi.mocked(prisma.$queryRaw).mockResolvedValue([
      { organizationId: "clorg11111111111111111111", defaultBrandKitId: AEG_ID },
    ]);
    mocks.cacheDel.mockResolvedValue({ ok: true });

    expect(await setWorkspaceDefaultBrandKit(WORKSPACE_ID, PRO_ID)).toEqual({
      organizationId: "clorg11111111111111111111",
      previousBrandKitId: AEG_ID,
    });
    expect(prisma.workspace.update).toHaveBeenCalledWith({
      where: { id: WORKSPACE_ID },
      data: { defaultBrandKitId: PRO_ID },
      select: { id: true },
    });
    // The SDK's `workspaceSettings` carry the Workspace default kit's theme and CSS.
    expect(mocks.cacheDel).toHaveBeenCalledWith([createCacheKey.workspace.state(WORKSPACE_ID)]);
  });

  test("reads the replaced kit with the workspace row locked, so a concurrent change can't make it stale", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([
      { organizationId: "clorg11111111111111111111", defaultBrandKitId: AEG_ID },
    ]);
    mocks.cacheDel.mockResolvedValue({ ok: true });

    await setWorkspaceDefaultBrandKit(WORKSPACE_ID, PRO_ID);

    const [query, ...values] = vi.mocked(prisma.$queryRaw).mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    expect(query.join("?")).toMatch(/FROM "Workspace" WHERE "id" = \? FOR NO KEY UPDATE/);
    expect(values).toEqual([WORKSPACE_ID]);
    expect(vi.mocked(prisma.$queryRaw).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prisma.workspace.update).mock.invocationCallOrder[0]
    );
  });

  test("throws for an unknown workspace, writing nothing", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);

    await expect(setWorkspaceDefaultBrandKit(WORKSPACE_ID, PRO_ID)).rejects.toThrow("Workspace");
    expect(prisma.workspace.update).not.toHaveBeenCalled();
  });
});

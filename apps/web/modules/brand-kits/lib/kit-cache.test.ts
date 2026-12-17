import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE, invalidateBrandKitCaches } from "./kit-cache";

const mocks = vi.hoisted(() => ({ cacheDel: vi.fn() }));

vi.mock("@/lib/cache", () => ({ cache: { del: mocks.cacheDel } }));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn() } }));

// The environment state and the Targeting list carry the kit's theme and CSS, so both go (ADR 0101).
const stateKeys = (workspaceId: string) => [
  createCacheKey.workspace.state(workspaceId),
  createCacheKey.workspace.targeting(workspaceId),
];
const ids = (count: number) =>
  Array.from({ length: count }, (_, index) => `ws-${String(index).padStart(4, "0")}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cacheDel.mockResolvedValue({ ok: true });
});

describe("invalidateBrandKitCaches", () => {
  test("a kit available in all workspaces invalidates every workspace of its organization, page by page", async () => {
    const all = ids(BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE + 3);
    const workspaces = [
      ...all.map((id) => ({ id, organizationId: "org-1" })),
      { id: "ws-other-org", organizationId: "org-2" },
    ];
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue({
      organizationId: "org-1",
      availability: "all",
    } as never);
    // Answers like Prisma: filters by organization, orders by id, starts at the cursor (inclusive), then
    // applies skip and take.
    vi.mocked(prisma.workspace.findMany).mockImplementation((async (args: {
      where: { organizationId: string };
      cursor?: { id: string };
      skip?: number;
      take?: number;
    }) => {
      const rows = workspaces
        .filter(({ organizationId }) => organizationId === args.where.organizationId)
        .sort((a, b) => a.id.localeCompare(b.id));
      const from = (args.cursor ? rows.findIndex(({ id }) => id === args.cursor?.id) : 0) + (args.skip ?? 0);
      const to = args.take === undefined ? undefined : from + args.take;
      return rows.slice(from, to).map(({ id }) => ({ id }));
    }) as never);

    await invalidateBrandKitCaches("kit-1");

    const invalidated = mocks.cacheDel.mock.calls.flatMap(([keys]) => keys as string[]);
    expect(invalidated).toHaveLength(all.length * 2);
    expect(new Set(invalidated)).toEqual(new Set(all.flatMap(stateKeys)));
    for (const [keys] of mocks.cacheDel.mock.calls) {
      expect((keys as string[]).length).toBeLessThanOrEqual(BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE * 2);
    }
  });

  test("a kit limited to selected workspaces invalidates those that select it, default to it or use it", async () => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue({
      organizationId: "org-1",
      availability: "workspaces",
    } as never);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: "ws-a" }, { id: "ws-b" }]);

    await invalidateBrandKitCaches("kit-1");

    expect(prisma.workspace.findMany).not.toHaveBeenCalled();
    expect(mocks.cacheDel).toHaveBeenCalledWith([...stateKeys("ws-a"), ...stateKeys("ws-b")]);
    // A Pop-up wears its kit in the Targeting list (ADR 0108), so its workspace is reached too.
    const [query] = vi.mocked(prisma.$queryRaw).mock.calls[0] as unknown as [TemplateStringsArray];
    expect(query.join("?")).toContain('FROM "Creative" WHERE "brandKitId" = ?');
  });

  test("an unknown kit invalidates nothing", async () => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue(null);

    await invalidateBrandKitCaches("kit-gone");

    expect(mocks.cacheDel).not.toHaveBeenCalled();
  });

  test("a failure is logged, never thrown", async () => {
    vi.mocked(prisma.brandKit.findUnique).mockRejectedValue(new Error("db down"));

    await expect(invalidateBrandKitCaches("kit-1")).resolves.toBeUndefined();
  });

  test("a cache that refuses the delete is logged, never thrown", async () => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue({
      organizationId: "org-1",
      availability: "workspaces",
    } as never);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: "ws-a" }]);
    mocks.cacheDel.mockResolvedValue({ ok: false, error: new Error("redis down") });

    await expect(invalidateBrandKitCaches("kit-1")).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      { brandKitId: "kit-1" },
      "Could not invalidate the workspace state after a brand kit change"
    );
  });
});

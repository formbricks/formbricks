import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE, invalidateBrandKitCaches } from "./kit-cache";

const mocks = vi.hoisted(() => ({ cacheDel: vi.fn() }));

vi.mock("@/lib/cache", () => ({ cache: { del: mocks.cacheDel } }));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn() } }));

const stateKey = (workspaceId: string) => createCacheKey.workspace.state(workspaceId);
const ids = (count: number) =>
  Array.from({ length: count }, (_, index) => `ws-${String(index).padStart(4, "0")}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cacheDel.mockResolvedValue({ ok: true });
});

describe("invalidateBrandKitCaches", () => {
  test("a kit available in all workspaces invalidates every workspace of its organization, page by page", async () => {
    const all = ids(BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE + 3);
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue({
      organizationId: "org-1",
      availability: "all",
    } as never);
    vi.mocked(prisma.workspace.findMany).mockImplementation((async (args: {
      cursor?: { id: string };
      take: number;
    }) => {
      const start = args.cursor ? all.indexOf(args.cursor.id) + 1 : 0;
      return all.slice(start, start + args.take).map((id) => ({ id }));
    }) as never);

    await invalidateBrandKitCaches("kit-1");

    expect(prisma.workspace.findMany).toHaveBeenNthCalledWith(1, {
      where: { organizationId: "org-1" },
      select: { id: true },
      orderBy: { id: "asc" },
      take: BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE,
    });
    expect(prisma.workspace.findMany).toHaveBeenNthCalledWith(2, {
      where: { organizationId: "org-1" },
      select: { id: true },
      orderBy: { id: "asc" },
      take: BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE,
      cursor: { id: all[BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE - 1] },
      skip: 1,
    });
    expect(mocks.cacheDel).toHaveBeenCalledTimes(2);
    expect(mocks.cacheDel.mock.calls.flatMap(([keys]) => keys)).toEqual(all.map(stateKey));
  });

  test("a kit limited to selected workspaces invalidates those that select it, default to it or use it", async () => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue({
      organizationId: "org-1",
      availability: "workspaces",
    } as never);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: "ws-a" }, { id: "ws-b" }]);

    await invalidateBrandKitCaches("kit-1");

    expect(prisma.workspace.findMany).not.toHaveBeenCalled();
    expect(mocks.cacheDel).toHaveBeenCalledWith([stateKey("ws-a"), stateKey("ws-b")]);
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
});

import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { updateBrandKit } from "./kits";

/**
 * The CSS half of a kit save: processing spends one unit of the saver's custom CSS budget per save that
 * edits the CSS, whichever pass first sees the edit. The budget (`applyRateLimit`) and the plan are the
 * mocked boundaries; the CSS resolver and processor are real. Everything else about saving is covered
 * against PostgreSQL (`kits.integration.test.ts`).
 */

vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));
vi.mock("@/modules/custom-css/lib/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/custom-css/lib/access")>()),
  getCustomCssPlanAllowed: vi.fn(async () => true),
}));
vi.mock("./authorization", () => ({ projectBrandKitsAfterCommit: vi.fn() }));
vi.mock("./kit-cache", () => ({ invalidateBrandKitCaches: vi.fn() }));
vi.mock("./kit-storage", () => ({ deleteBrandKitFilesBestEffort: vi.fn() }));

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
  _count: { surveys: 0 },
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
  test("an edit first seen when re-resolving under the lock spends the budget once", async () => {
    // Re-sends the stored CSS, so the first pass sees no change; another save changed it meanwhile.
    stored("a{}", "b{}");

    await save("a{}");

    expect(budgetSpent()).toEqual(["user-1"]);
  });

  test("an edit re-resolved after a concurrent change spends the budget once", async () => {
    stored("x{}", "y{}");

    await save("a{}");

    expect(budgetSpent()).toEqual(["user-1"]);
  });

  test("an edit spends the budget once when nothing changed in between", async () => {
    stored("x{}", "x{}");

    await save("a{}");

    expect(budgetSpent()).toEqual(["user-1"]);
  });

  test("re-sending the stored CSS spends nothing", async () => {
    stored("a{}", "a{}");

    await save("a{}");

    expect(budgetSpent()).toEqual([]);
  });
});

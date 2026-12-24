import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";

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
vi.mock("../authorization", () => ({ projectBrandKitsAfterCommit: vi.fn() }));
vi.mock("../kit-cache", () => ({ invalidateBrandKitCaches: vi.fn() }));
vi.mock("../kit-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../kit-storage")>()),
  deleteBrandKitFilesBestEffort: vi.fn(),
  moveKitFilesToSurveys: vi.fn(),
  selectUnreferencedLegacyKitKeys: vi.fn(),
}));
vi.mock("../kit-usage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../kit-usage")>()),
  readUsage: vi.fn(),
  writeAvailability: vi.fn(),
}));
// The JSONB workflow queries run against real PostgreSQL in workflow-usage.integration.test.ts.
vi.mock("../workflow-usage", () => ({
  countBrandKitWorkflows: vi.fn(() => Promise.resolve(new Map())),
  moveWorkflowSteps: vi.fn(() => Promise.resolve({ workflowIds: [], workspaceIds: [] })),
}));

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$transaction.mockImplementation(async (callback) =>
    typeof callback === "function" ? callback(prisma) : []
  );
  prisma.$queryRaw.mockResolvedValue([{ id: "kit-1" }]);
  vi.mocked(applyRateLimit).mockResolvedValue(undefined as never);
});
export const knownError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError("database error", { code, clientVersion: "test" });

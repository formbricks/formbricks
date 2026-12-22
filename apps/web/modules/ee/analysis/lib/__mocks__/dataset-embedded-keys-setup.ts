import { vi } from "vitest";
import { EMBEDDED_DATA_KEY_DIMENSION } from "../dataset-embedded-keys";

const { mockCache, mockExecute } = vi.hoisted(() => ({
  mockCache: { get: vi.fn(), set: vi.fn(), tryLock: vi.fn(), runRedisOperation: vi.fn() },
  mockExecute: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/cache", () => ({ cache: mockCache }));
vi.mock("@/modules/ee/analysis/api/lib/cube-client", () => ({
  CubeQueryError: class extends Error {
    name = "CubeQueryError";
  },
  executeTenantScopedQuery: mockExecute,
}));
// vitestSetup.ts fakes `crypto` for the license checks; a member name is a real hash.
vi.unmock("crypto");

export const scope = {
  datasetId: "frd-1",
  workspaceId: "workspace-1",
  organizationId: "organization-1",
  actor: { type: "user" as const, id: "user-1" },
};
export const rows = (...keys: unknown[]) =>
  keys.map((key) => ({ [EMBEDDED_DATA_KEY_DIMENSION]: key, "FeedbackRecords.count": 1 }));
export const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

export { mockCache, mockExecute };

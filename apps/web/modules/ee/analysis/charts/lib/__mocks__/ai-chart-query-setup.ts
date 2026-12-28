import { vi } from "vitest";

const mocks = vi.hoisted(() => ({
  generateOrganizationAIObject: vi.fn(),
  getAIDataProfile: vi.fn(),
}));

const aiTimeoutEnv = vi.hoisted(() => ({ multiplier: 1 }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...original,
    env: {
      ...original.env,
      get AI_TIMEOUT_MULTIPLIER() {
        return aiTimeoutEnv.multiplier;
      },
    },
  };
});

vi.mock("@/lib/ai/service", () => ({
  generateOrganizationAIObject: mocks.generateOrganizationAIObject,
}));

vi.mock("@/modules/ee/analysis/lib/ai-schema-context", () => ({
  generateSchemaContext: vi.fn(() => "schema context"),
}));

vi.mock("@/modules/ee/analysis/lib/ai-data-profile.server", () => ({
  getAIDataProfile: mocks.getAIDataProfile,
}));

export const resetAiChartQueryMocks = () => {
  aiTimeoutEnv.multiplier = 1;
  vi.clearAllMocks();
  mocks.getAIDataProfile.mockResolvedValue(null);
};

export { aiTimeoutEnv, mocks };

import type { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import type { createAzure } from "@ai-sdk/azure";
import type { createVertex } from "@ai-sdk/google-vertex";
import type { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { vi } from "vitest";

type ProviderFactory<Args extends unknown[]> = (...args: Args) => ReturnType<typeof createMockProvider>;

const mocks = vi.hoisted(() => ({
  createAmazonBedrock: vi.fn<ProviderFactory<Parameters<typeof createAmazonBedrock>>>(),
  createAzure: vi.fn<ProviderFactory<Parameters<typeof createAzure>>>(),
  createVertex: vi.fn<ProviderFactory<Parameters<typeof createVertex>>>(),
  createOpenAICompatible: vi.fn<ProviderFactory<Parameters<typeof createOpenAICompatible>>>(),
}));

vi.mock("@ai-sdk/google-vertex", () => ({
  createVertex: mocks.createVertex,
}));

vi.mock("@ai-sdk/amazon-bedrock", () => ({
  createAmazonBedrock: mocks.createAmazonBedrock,
}));

vi.mock("@ai-sdk/azure", () => ({
  createAzure: mocks.createAzure,
}));

vi.mock("@ai-sdk/openai-compatible", () => ({
  createOpenAICompatible: mocks.createOpenAICompatible,
}));

export const createMockProvider = (providerName: string) =>
  vi.fn<(modelName: string) => { providerName: string; modelName: string }>((modelName) => ({
    providerName,
    modelName,
  }));

export { mocks };

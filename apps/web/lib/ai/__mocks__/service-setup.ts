import { vi } from "vitest";

const mocks = vi.hoisted(() => ({
  generateObject: vi.fn(),
  streamObject: vi.fn(),
  generateText: vi.fn(),
  isAiConfigured: vi.fn(),
  classifyAIProviderError: vi.fn(),
  getOrganization: vi.fn(),
  isFeatureOn: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
  wrapAiModelWithTracing: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/ai", async (importOriginal) => ({
  // Real: the service and its log helper only check `instanceof` against it.
  AIOAuthTokenError: (await importOriginal<typeof import("@formbricks/ai")>()).AIOAuthTokenError,
  AIConfigurationError: class AIConfigurationError extends Error {
    code: string;
    details: Record<string, unknown>;

    constructor(code: string, message: string, details: Record<string, unknown> = {}) {
      super(message);
      this.name = "AIConfigurationError";
      this.code = code;
      this.details = details;
    }
  },
  AIOutputTokenLimitError: class AIOutputTokenLimitError extends Error {
    details: Record<string, number>;

    constructor(details: Record<string, number> = {}) {
      super("AI generation stopped because the output token limit was reached");
      this.name = "AIOutputTokenLimitError";
      this.details = details;
    }
  },
  generateObject: mocks.generateObject,
  streamObject: mocks.streamObject,
  generateText: mocks.generateText,
  isAiConfigured: mocks.isAiConfigured,
  classifyAIProviderError: mocks.classifyAIProviderError,
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: mocks.loggerError,
    warn: mocks.loggerWarn,
  },
}));

vi.mock("@/lib/env", () => ({
  env: {
    AI_PROVIDER: "google",
    AI_MODEL: "gemini-2.5-flash",
    AI_GOOGLE_CLOUD_PROJECT: "google-cloud-project",
    AI_GOOGLE_CLOUD_LOCATION: "us-central1",
    AI_GOOGLE_CLOUD_CREDENTIALS_JSON: undefined,
    AI_GOOGLE_CLOUD_APPLICATION_CREDENTIALS: "/tmp/google-cloud.json",
    AI_AWS_REGION: "us-east-1",
    AI_AWS_ACCESS_KEY_ID: "aws-access-key-id",
    AI_AWS_SECRET_ACCESS_KEY: "aws-secret-access-key",
    AI_AWS_SESSION_TOKEN: undefined,
    AI_AZURE_BASE_URL: "https://example-resource.openai.azure.com/openai",
    AI_AZURE_RESOURCE_NAME: undefined,
    AI_AZURE_API_KEY: "azure-api-key",
    AI_AZURE_API_VERSION: "v1",
  },
}));

vi.mock("@/lib/organization/service", () => ({
  getOrganization: mocks.getOrganization,
}));

vi.mock("@/modules/entitlements/lib/feature-access", () => ({
  isFeatureOn: mocks.isFeatureOn,
}));

vi.mock("@/lib/posthog/ai-tracing", () => ({
  wrapAiModelWithTracing: mocks.wrapAiModelWithTracing,
}));

export const resetServiceMocks = () => {
  vi.clearAllMocks();

  mocks.isAiConfigured.mockReturnValue(true);
  mocks.classifyAIProviderError.mockReturnValue(undefined);
  mocks.getOrganization.mockResolvedValue({
    id: "org_1",
    isAISmartToolsEnabled: true,
  });
  mocks.isFeatureOn.mockResolvedValue(true);
};

export { mocks };

import { createMockProvider, mocks } from "./__mocks__/provider-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { modelFetch } from "./model-fetch";
import {
  AIConfigurationError,
  getAiConfigurationStatus,
  getAiModel,
  resetLanguageModelCache,
} from "./provider";
import { openaiCompatibleProviderAdapter } from "./providers/openai-compatible";
import type { AIEnvironment } from "./types";

describe("packages/ai provider helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetLanguageModelCache();
  });

  test("reports a fully configured OpenAI-compatible instance with the base URL and model", () => {
    expect(
      getAiConfigurationStatus({
        AI_PROVIDER: "openai-compatible",
        AI_MODEL: "Qwen/Qwen2.5-7B-Instruct",
        AI_OPENAI_COMPATIBLE_BASE_URL: "http://vllm:8000/v1",
      })
    ).toEqual({
      provider: "openai-compatible",
      model: "Qwen/Qwen2.5-7B-Instruct",
      isConfigured: true,
      missingFields: [],
      invalidFields: [],
      providerStatus: {
        provider: "openai-compatible",
        model: "Qwen/Qwen2.5-7B-Instruct",
        isConfigured: true,
        missingFields: [],
        invalidFields: [],
      },
    });
  });

  test("treats the OpenAI-compatible instance as not configured when the base URL is missing", () => {
    expect(
      getAiConfigurationStatus({
        AI_PROVIDER: "openai-compatible",
        AI_MODEL: "Qwen/Qwen2.5-7B-Instruct",
      })
    ).toMatchObject({
      provider: "openai-compatible",
      model: "Qwen/Qwen2.5-7B-Instruct",
      isConfigured: false,
      missingFields: ["AI_OPENAI_COMPATIBLE_BASE_URL"],
      errorCode: "providerNotConfigured",
    });
  });

  test("treats the OpenAI-compatible instance as not configured when the model is missing", () => {
    expect(
      getAiConfigurationStatus({
        AI_PROVIDER: "openai-compatible",
        AI_OPENAI_COMPATIBLE_BASE_URL: "http://vllm:8000/v1",
      })
    ).toMatchObject({
      provider: "openai-compatible",
      model: null,
      isConfigured: false,
      missingFields: ["AI_MODEL"],
      errorCode: "providerNotConfigured",
    });
  });

  test("treats the OpenAI-compatible instance as not configured when the base URL is invalid", () => {
    expect(
      getAiConfigurationStatus({
        AI_PROVIDER: "openai-compatible",
        AI_MODEL: "Qwen/Qwen2.5-7B-Instruct",
        AI_OPENAI_COMPATIBLE_BASE_URL: "not-a-url",
      })
    ).toMatchObject({
      provider: "openai-compatible",
      isConfigured: false,
      invalidFields: ["AI_OPENAI_COMPATIBLE_BASE_URL"],
      errorCode: "providerNotConfigured",
    });
  });

  test("treats the OpenAI-compatible instance as not configured when the headers JSON is invalid", () => {
    expect(
      getAiConfigurationStatus({
        AI_PROVIDER: "openai-compatible",
        AI_MODEL: "Qwen/Qwen2.5-7B-Instruct",
        AI_OPENAI_COMPATIBLE_BASE_URL: "http://vllm:8000/v1",
        AI_OPENAI_COMPATIBLE_HEADERS_JSON: "{not-json}",
      })
    ).toMatchObject({
      provider: "openai-compatible",
      isConfigured: false,
      invalidFields: ["AI_OPENAI_COMPATIBLE_HEADERS_JSON"],
      errorCode: "providerNotConfigured",
    });
  });

  test("treats the OpenAI-compatible instance as not configured when the query params JSON is invalid", () => {
    expect(
      getAiConfigurationStatus({
        AI_PROVIDER: "openai-compatible",
        AI_MODEL: "Qwen/Qwen2.5-7B-Instruct",
        AI_OPENAI_COMPATIBLE_BASE_URL: "http://vllm:8000/v1",
        AI_OPENAI_COMPATIBLE_QUERY_PARAMS_JSON: "[]",
      })
    ).toMatchObject({
      provider: "openai-compatible",
      isConfigured: false,
      invalidFields: ["AI_OPENAI_COMPATIBLE_QUERY_PARAMS_JSON"],
      errorCode: "providerNotConfigured",
    });
  });

  test("creates and caches an OpenAI-compatible model with all provider-shaping fields", () => {
    const openaiCompatibleProvider = createMockProvider("openai-compatible");
    mocks.createOpenAICompatible.mockReturnValue(openaiCompatibleProvider);

    const environment: AIEnvironment = {
      AI_PROVIDER: "openai-compatible",
      AI_MODEL: "Qwen/Qwen2.5-7B-Instruct",
      AI_OPENAI_COMPATIBLE_BASE_URL: "http://vllm:8000/v1",
      AI_OPENAI_COMPATIBLE_API_KEY: "vllm-api-key",
      AI_OPENAI_COMPATIBLE_PROVIDER_NAME: "qwen-vllm",
      AI_OPENAI_COMPATIBLE_SUPPORTS_STRUCTURED_OUTPUTS: "true",
      AI_OPENAI_COMPATIBLE_HEADERS_JSON: JSON.stringify({ "X-Tenant": "acme" }),
      AI_OPENAI_COMPATIBLE_QUERY_PARAMS_JSON: JSON.stringify({ "api-version": "2024-01" }),
    };

    const firstModel = getAiModel(environment);
    const secondModel = getAiModel(environment);

    expect(firstModel).toEqual({ providerName: "openai-compatible", modelName: "Qwen/Qwen2.5-7B-Instruct" });
    expect(secondModel).toBe(firstModel);
    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith({
      fetch: modelFetch,
      name: "qwen-vllm",
      baseURL: "http://vllm:8000/v1",
      supportsStructuredOutputs: true,
      apiKey: "vllm-api-key",
      headers: { "X-Tenant": "acme" },
      queryParams: { "api-version": "2024-01" },
    });
    expect(openaiCompatibleProvider).toHaveBeenCalledWith("Qwen/Qwen2.5-7B-Instruct");
    expect(mocks.createOpenAICompatible).toHaveBeenCalledTimes(1);
  });

  test("creates an OpenAI-compatible model without an API key and defaults the provider name", () => {
    const openaiCompatibleProvider = createMockProvider("openai-compatible");
    mocks.createOpenAICompatible.mockReturnValue(openaiCompatibleProvider);

    const model = getAiModel({
      AI_PROVIDER: "openai-compatible",
      AI_MODEL: "Qwen/Qwen2.5-7B-Instruct",
      AI_OPENAI_COMPATIBLE_BASE_URL: "http://vllm:8000/v1",
    });

    expect(model).toEqual({ providerName: "openai-compatible", modelName: "Qwen/Qwen2.5-7B-Instruct" });
    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith({
      fetch: modelFetch,
      name: "openai-compatible",
      baseURL: "http://vllm:8000/v1",
      supportsStructuredOutputs: false,
    });
    expect(openaiCompatibleProvider).toHaveBeenCalledWith("Qwen/Qwen2.5-7B-Instruct");
  });

  test("does not reuse a cached OpenAI-compatible model after the base URL changes", () => {
    const firstProvider = createMockProvider("openai-compatible");
    const secondProvider = createMockProvider("openai-compatible");
    mocks.createOpenAICompatible.mockReturnValueOnce(firstProvider).mockReturnValueOnce(secondProvider);

    const firstModel = getAiModel({
      AI_PROVIDER: "openai-compatible",
      AI_MODEL: "Qwen/Qwen2.5-7B-Instruct",
      AI_OPENAI_COMPATIBLE_BASE_URL: "http://vllm-a:8000/v1",
    });
    const secondModel = getAiModel({
      AI_PROVIDER: "openai-compatible",
      AI_MODEL: "Qwen/Qwen2.5-7B-Instruct",
      AI_OPENAI_COMPATIBLE_BASE_URL: "http://vllm-b:8000/v1",
    });

    expect(secondModel).not.toBe(firstModel);
    expect(mocks.createOpenAICompatible).toHaveBeenCalledTimes(2);
  });

  describe("OpenAI-compatible auth modes", () => {
    const oauthEnvironment: AIEnvironment = {
      AI_PROVIDER: "openai-compatible",
      AI_MODEL: "gateway-model",
      AI_OPENAI_COMPATIBLE_BASE_URL: "https://gateway.example.internal/v1",
      AI_OPENAI_COMPATIBLE_AUTH_MODE: "oauth2-client-credentials",
      AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: "https://gateway.example.internal/oauth/token",
      AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_ID: "test-client",
      AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_SECRET: "test-secret-value",
    };

    test("keeps api-key mode's provider call args exactly as before, with stray OAuth vars ignored", () => {
      mocks.createOpenAICompatible.mockReturnValue(createMockProvider("openai-compatible"));

      getAiModel({
        AI_PROVIDER: "openai-compatible",
        AI_MODEL: "Qwen/Qwen2.5-7B-Instruct",
        AI_OPENAI_COMPATIBLE_BASE_URL: "http://vllm:8000/v1",
        AI_OPENAI_COMPATIBLE_API_KEY: "vllm-api-key",
        AI_OPENAI_COMPATIBLE_PROVIDER_NAME: "qwen-vllm",
        AI_OPENAI_COMPATIBLE_SUPPORTS_STRUCTURED_OUTPUTS: "true",
        AI_OPENAI_COMPATIBLE_HEADERS_JSON: JSON.stringify({ "X-Tenant": "acme" }),
        AI_OPENAI_COMPATIBLE_QUERY_PARAMS_JSON: JSON.stringify({ "api-version": "2024-01" }),
        AI_OPENAI_COMPATIBLE_AUTH_MODE: "api-key",
        AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: "not-a-url",
        AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE: "bogus",
      });

      expect(mocks.createOpenAICompatible.mock.calls[0][0]).toStrictEqual({
        fetch: modelFetch,
        name: "qwen-vllm",
        baseURL: "http://vllm:8000/v1",
        supportsStructuredOutputs: true,
        apiKey: "vllm-api-key",
        headers: { "X-Tenant": "acme" },
        queryParams: { "api-version": "2024-01" },
      });
    });

    test("passes a fetch wrapper and no apiKey in oauth2-client-credentials mode", () => {
      mocks.createOpenAICompatible.mockReturnValue(createMockProvider("openai-compatible"));

      expect(getAiConfigurationStatus(oauthEnvironment).isConfigured).toBe(true);
      getAiModel(oauthEnvironment);

      const options = mocks.createOpenAICompatible.mock.calls[0][0] as Record<string, unknown>;
      expect(options).toMatchObject({
        name: "openai-compatible",
        baseURL: "https://gateway.example.internal/v1",
        supportsStructuredOutputs: false,
      });
      expect(options.fetch).toBeTypeOf("function");
      expect(options).not.toHaveProperty("apiKey");
    });

    test("reports every missing OAuth credential", () => {
      expect(
        getAiConfigurationStatus({
          AI_PROVIDER: "openai-compatible",
          AI_MODEL: "gateway-model",
          AI_OPENAI_COMPATIBLE_BASE_URL: "https://gateway.example.internal/v1",
          AI_OPENAI_COMPATIBLE_AUTH_MODE: "oauth2-client-credentials",
        })
      ).toMatchObject({
        isConfigured: false,
        missingFields: [
          "AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL",
          "AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_ID",
          "AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_SECRET",
        ],
        errorCode: "providerNotConfigured",
      });
    });

    test("fails closed on an unrecognised auth mode", () => {
      const environment: AIEnvironment = { ...oauthEnvironment, AI_OPENAI_COMPATIBLE_AUTH_MODE: "oauth2" };

      expect(getAiConfigurationStatus(environment)).toMatchObject({
        isConfigured: false,
        invalidFields: ["AI_OPENAI_COMPATIBLE_AUTH_MODE"],
      });
      expect(() => getAiModel(environment)).toThrowError(AIConfigurationError);
      expect(mocks.createOpenAICompatible).not.toHaveBeenCalled();
    });

    test.each([
      ["AI_OPENAI_COMPATIBLE_API_KEY", { AI_OPENAI_COMPATIBLE_API_KEY: "static-key" }],
      [
        "AI_OPENAI_COMPATIBLE_BASE_URL",
        { AI_OPENAI_COMPATIBLE_BASE_URL: "http://gateway.example.internal/v1" },
      ],
      ["AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL", { AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: "ftp://idp/token" }],
      [
        "AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL",
        { AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: "http://idp.example.internal/token" },
      ],
      ["AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE", { AI_OPENAI_COMPATIBLE_OAUTH_AUTH_STYLE: "header" }],
      [
        "AI_OPENAI_COMPATIBLE_OAUTH_EXTRA_PARAMS_JSON",
        { AI_OPENAI_COMPATIBLE_OAUTH_EXTRA_PARAMS_JSON: "[1]" },
      ],
    ])("flags %s as invalid in oauth mode", (field, overrides) => {
      expect(getAiConfigurationStatus({ ...oauthEnvironment, ...overrides })).toMatchObject({
        isConfigured: false,
        invalidFields: [field],
      });
    });

    test("builds a new model when the client secret rotates, without the secret in the cache key", () => {
      mocks.createOpenAICompatible
        .mockReturnValueOnce(createMockProvider("openai-compatible"))
        .mockReturnValueOnce(createMockProvider("openai-compatible"));

      const firstModel = getAiModel(oauthEnvironment);
      expect(getAiModel(oauthEnvironment)).toBe(firstModel);
      const rotatedModel = getAiModel({
        ...oauthEnvironment,
        AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_SECRET: "rotated-secret-value",
      });

      expect(rotatedModel).not.toBe(firstModel);
      expect(mocks.createOpenAICompatible).toHaveBeenCalledTimes(2);

      const cacheKey = openaiCompatibleProviderAdapter.buildCacheKey("gateway-model", oauthEnvironment);
      expect(cacheKey).not.toContain("test-secret-value");
      expect(cacheKey).toContain("oauthClientSecretFingerprint");
    });
  });

  test("throws a helpful error when the active model is missing", () => {
    const getModel = (): ReturnType<typeof getAiModel> =>
      getAiModel({
        AI_PROVIDER: "google",
        AI_GOOGLE_CLOUD_PROJECT: "test-project",
        AI_GOOGLE_CLOUD_LOCATION: "us-central1",
        AI_GOOGLE_CLOUD_APPLICATION_CREDENTIALS: "/tmp/google-cloud.json",
      });

    expect(getModel).toThrowError(AIConfigurationError);
    expect(getModel).toThrowError(/AI_MODEL/);
  });
});

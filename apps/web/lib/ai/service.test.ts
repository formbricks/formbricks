import { mocks } from "./__mocks__/service-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  assertOrganizationAIConfigured,
  generateOrganizationAIObject,
  generateOrganizationAIText,
  getOrganizationAIConfig,
  isInstanceAIConfigured,
} from "./service";

describe("AI organization service", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.isAiConfigured.mockReturnValue(true);
    mocks.classifyAIProviderError.mockReturnValue(undefined);
    mocks.getOrganization.mockResolvedValue({
      id: "org_1",
      isAISmartToolsEnabled: true,
    });
    mocks.isFeatureOn.mockResolvedValue(true);
  });

  test("returns the instance AI status and organization settings", async () => {
    const configured = isInstanceAIConfigured();
    const result = await getOrganizationAIConfig("org_1");

    expect(configured).toBe(true);
    expect(result).toMatchObject({
      organizationId: "org_1",
      isAISmartToolsEnabled: true,
      isAISmartToolsEntitled: true,
      isInstanceConfigured: true,
    });
  });

  test("throws when the organization cannot be found", async () => {
    mocks.getOrganization.mockResolvedValueOnce(null);

    await expect(getOrganizationAIConfig("org_missing")).rejects.toThrow(ResourceNotFoundError);
  });

  test("fails closed when the organization is not entitled to AI", async () => {
    mocks.isFeatureOn.mockResolvedValueOnce(false);

    await expect(assertOrganizationAIConfigured("org_1")).rejects.toThrow(OperationNotAllowedError);
  });

  test("fails closed when the requested AI capability is disabled", async () => {
    mocks.getOrganization.mockResolvedValueOnce({
      id: "org_1",
      isAISmartToolsEnabled: false,
    });

    await expect(assertOrganizationAIConfigured("org_1")).rejects.toThrow(OperationNotAllowedError);
  });

  test("fails closed when the instance AI configuration is incomplete", async () => {
    mocks.isAiConfigured.mockReturnValueOnce(false);

    await expect(assertOrganizationAIConfigured("org_1")).rejects.toThrow(OperationNotAllowedError);
  });

  test("generates organization AI text with the configured package abstraction", async () => {
    const generatedText = { text: "Translated text" };
    mocks.generateText.mockResolvedValueOnce(generatedText);

    const result = await generateOrganizationAIText({
      organizationId: "org_1",
      prompt: "Translate this survey",
    });

    expect(result).toBe(generatedText);
    expect(mocks.generateText).toHaveBeenCalledWith(
      {
        prompt: "Translate this survey",
      },
      expect.objectContaining({
        AI_PROVIDER: "google",
        AI_MODEL: "gemini-2.5-flash",
        AI_GOOGLE_CLOUD_PROJECT: "google-cloud-project",
      }),
      undefined
    );
  });

  test("wraps the model with PostHog tracing when aiTracing is provided (text)", async () => {
    mocks.generateText.mockResolvedValueOnce({ text: "Translated text" });

    await generateOrganizationAIText({
      organizationId: "org_1",
      aiTracing: { distinctId: "user_1", feature: "ai_survey_generation" },
      prompt: "Translate this survey",
    });

    const wrapModel: (model: unknown) => unknown = mocks.generateText.mock.calls[0][2];
    expect(wrapModel).toBeInstanceOf(Function);

    const rawModel = { providerName: "google" };
    wrapModel(rawModel);
    expect(mocks.wrapAiModelWithTracing).toHaveBeenCalledWith(rawModel, {
      organizationId: "org_1",
      distinctId: "user_1",
      feature: "ai_survey_generation",
    });
  });

  test("generates organization AI objects with the configured package abstraction", async () => {
    const generatedObject = { object: { name: "Generated survey" } };
    const schema = { type: "object" };
    mocks.generateObject.mockResolvedValueOnce(generatedObject);

    const result = await generateOrganizationAIObject<{ name: string }>({
      organizationId: "org_1",
      schema,
      prompt: "Generate a survey",
    } as unknown as Parameters<typeof generateOrganizationAIObject<{ name: string }>>[0]);

    expect(result).toBe(generatedObject);
    expect(mocks.generateObject).toHaveBeenCalledWith(
      {
        schema,
        prompt: "Generate a survey",
      },
      expect.objectContaining({
        AI_PROVIDER: "google",
        AI_MODEL: "gemini-2.5-flash",
        AI_GOOGLE_CLOUD_PROJECT: "google-cloud-project",
      }),
      undefined
    );
  });

  test("wraps the model with PostHog tracing when aiTracing is provided (object)", async () => {
    mocks.generateObject.mockResolvedValueOnce({ object: { name: "Generated survey" } });

    await generateOrganizationAIObject({
      organizationId: "org_1",
      aiTracing: { distinctId: "user_1", feature: "ai_chart_query", workspaceId: "ws_1" },
      schema: { type: "object" },
      prompt: "Generate a survey",
    } as unknown as Parameters<typeof generateOrganizationAIObject>[0]);

    const wrapModel: (model: unknown) => unknown = mocks.generateObject.mock.calls[0][2];
    expect(wrapModel).toBeInstanceOf(Function);

    const rawModel = { providerName: "google" };
    wrapModel(rawModel);
    expect(mocks.wrapAiModelWithTracing).toHaveBeenCalledWith(rawModel, {
      organizationId: "org_1",
      distinctId: "user_1",
      feature: "ai_chart_query",
      workspaceId: "ws_1",
    });
  });

  test("logs generation errors by name and frames, never the message, and rethrows them", async () => {
    const modelError = new Error("provider boom");
    mocks.generateText.mockRejectedValueOnce(modelError);

    await expect(
      generateOrganizationAIText({
        organizationId: "org_1",
        prompt: "Translate this survey",
      })
    ).rejects.toThrow(modelError);
    expect(mocks.loggerError).toHaveBeenCalledWith(
      {
        organizationId: "org_1",
        isInstanceConfigured: true,
        errorCode: undefined,
        statusCode: undefined,
        isQuotaExhausted: undefined,
        isRetryable: undefined,
        isAuthFailure: undefined,
        errName: "Error",
        errStack: expect.stringMatching(/^ +at \S.*(?:\n +at \S.*)*$/),
      },
      "Failed to generate organization AI text"
    );
  });

  test("logs object generation errors by name and frames, never the message, and rethrows them", async () => {
    const modelError = new Error("provider boom");
    mocks.generateObject.mockRejectedValueOnce(modelError);

    await expect(
      generateOrganizationAIObject({
        organizationId: "org_1",
        schema: { type: "object" },
        prompt: "Generate a survey",
      } as unknown as Parameters<typeof generateOrganizationAIObject>[0])
    ).rejects.toThrow(modelError);
    expect(mocks.loggerError).toHaveBeenCalledWith(
      {
        organizationId: "org_1",
        isInstanceConfigured: true,
        errorCode: undefined,
        statusCode: undefined,
        isQuotaExhausted: undefined,
        isRetryable: undefined,
        isAuthFailure: undefined,
        errName: "Error",
        errStack: expect.stringMatching(/^ +at \S.*(?:\n +at \S.*)*$/),
      },
      "Failed to generate organization AI object"
    );
  });

  // ENG-2831: every caller maps a token-limit overflow to a user-facing message, so it must not log at
  // error level — but the token counts still have to reach the logs.
  test("warns with the token counts instead of logging an error when the output token limit is hit", async () => {
    const { AIOutputTokenLimitError } = await import("@formbricks/ai");
    const details = { maxOutputTokens: 8192, outputTokens: 8192, reasoningTokens: 512 };
    const tokenLimitError = new AIOutputTokenLimitError(details);
    mocks.generateObject.mockRejectedValueOnce(tokenLimitError);

    await expect(
      generateOrganizationAIObject({
        organizationId: "org_1",
        schema: { type: "object" },
        prompt: "Translate this survey",
      } as unknown as Parameters<typeof generateOrganizationAIObject>[0])
    ).rejects.toBe(tokenLimitError);
    expect(mocks.loggerError).not.toHaveBeenCalled();
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      { organizationId: "org_1", ...details },
      "Failed to generate organization AI object: output token limit reached"
    );
  });

  test("warns rather than logging an error when a call runs out of its own timeout, with the same fields", async () => {
    const timeoutError = new DOMException("The operation timed out.", "TimeoutError");
    mocks.generateObject.mockRejectedValueOnce(timeoutError);

    await expect(
      generateOrganizationAIObject({
        organizationId: "org_1",
        schema: z.object({}),
        prompt: "Plan this import",
        timeout: 45_000,
      })
    ).rejects.toBe(timeoutError);
    expect(mocks.loggerError).not.toHaveBeenCalled();
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org_1",
        isInstanceConfigured: true,
        errName: "TimeoutError",
      }),
      "Failed to generate organization AI object"
    );
    expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain("The operation timed out.");
  });

  test("does not log an abort when the caller's own signal fired, even with a timeout set", async () => {
    const controller = new AbortController();
    controller.abort();
    const abortError = new DOMException("This operation was aborted", "AbortError");
    mocks.generateObject.mockRejectedValueOnce(abortError);

    await expect(
      generateOrganizationAIObject({
        organizationId: "org_1",
        schema: z.object({}),
        prompt: "Plan this import",
        timeout: 45_000,
        abortSignal: controller.signal,
      })
    ).rejects.toBe(abortError);
    expect(mocks.loggerError).not.toHaveBeenCalled();
    expect(mocks.loggerWarn).not.toHaveBeenCalled();
  });

  test("warns about an abort the caller did not make: its timeout firing during the SDK's retry backoff", async () => {
    const abortError = new DOMException("Delay was aborted", "AbortError");
    mocks.generateObject.mockRejectedValueOnce(abortError);

    await expect(
      generateOrganizationAIObject({
        organizationId: "org_1",
        schema: z.object({}),
        prompt: "Plan this import",
        timeout: 45_000,
        abortSignal: new AbortController().signal,
      })
    ).rejects.toBe(abortError);
    expect(mocks.loggerError).not.toHaveBeenCalled();
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org_1", errName: "AbortError" }),
      "Failed to generate organization AI object"
    );
    expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain("Delay was aborted");
  });

  test("converts a provider 429 from text generation into a TooManyRequestsError", async () => {
    const quotaError = new Error("Resource exhausted");
    mocks.generateText.mockRejectedValueOnce(quotaError);
    mocks.classifyAIProviderError.mockReturnValueOnce({
      isQuotaExhausted: true,
      isRetryable: true,
      statusCode: 429,
    });

    await expect(
      generateOrganizationAIText({ organizationId: "org_1", prompt: "Translate this survey" })
    ).rejects.toMatchObject({ name: "TooManyRequestsError", message: "ai_quota_exceeded" });
  });
});

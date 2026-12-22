import { mocks } from "./__mocks__/service-setup";
import { LEAKY_AI_ERRORS, buildRetryError, findPlantedContent } from "@/lib/ai/__mocks__/leaky-ai-errors";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  generateOrganizationAIObject,
  generateOrganizationAIText,
  getAISmartToolsUnavailableReason,
  streamOrganizationAIObject,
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

  // Casts rather than `any`: `@formbricks/ai` is mocked here, so the schema is never read — but the input
  // types still require a real one.
  const objectInput = () =>
    ({
      organizationId: "org_1",
      schema: { type: "object" },
      prompt: "Generate a survey",
    }) as unknown as Parameters<typeof generateOrganizationAIObject>[0];

  const streamInput = () =>
    ({ organizationId: "org_1", prompt: "Generate", schema: { type: "object" } }) as unknown as Parameters<
      typeof streamOrganizationAIObject
    >[0];

  const streamResult = (completion: Promise<unknown>) => {
    // The service hands this promise back untouched; keep it handled so a rejection asserted on
    // later does not surface as an unhandled rejection first.
    completion.catch(() => undefined);
    return { partialObjectStream: {}, completion };
  };

  test("converts a provider 429 into a TooManyRequestsError with the quota code", async () => {
    const quotaError = new Error("Resource exhausted");
    mocks.generateObject.mockRejectedValueOnce(quotaError);
    mocks.classifyAIProviderError.mockReturnValueOnce({
      isQuotaExhausted: true,
      isRetryable: true,
      statusCode: 429,
      retryAfterSeconds: 30,
    });

    await expect(
      generateOrganizationAIObject({
        organizationId: "org_1",
        schema: { type: "object" },
        prompt: "Generate a survey",
      } as unknown as Parameters<typeof generateOrganizationAIObject>[0])
    ).rejects.toMatchObject({ name: "TooManyRequestsError", message: "ai_quota_exceeded", retryAfter: 30 });

    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 429, isQuotaExhausted: true, isRetryable: true }),
      "Failed to generate organization AI object"
    );
  });

  test("rethrows non-quota provider errors unchanged", async () => {
    const serverError = new Error("provider 500");
    mocks.generateObject.mockRejectedValueOnce(serverError);
    mocks.classifyAIProviderError.mockReturnValueOnce({
      isQuotaExhausted: false,
      isRetryable: true,
      statusCode: 500,
    });

    await expect(
      generateOrganizationAIObject({
        organizationId: "org_1",
        schema: { type: "object" },
        prompt: "Generate a survey",
      } as unknown as Parameters<typeof generateOrganizationAIObject>[0])
    ).rejects.toBe(serverError);
  });

  describe("a caller that retries itself (`maxRetries: 0`)", () => {
    const failWith = async (
      statusCode: number,
      isRetryable: boolean,
      maxRetries: number | undefined,
      isAuthFailure = false
    ) => {
      const providerError = new Error(`provider ${statusCode}`);
      mocks.generateObject.mockRejectedValueOnce(providerError);
      mocks.classifyAIProviderError.mockReturnValue({
        isQuotaExhausted: false,
        isRetryable,
        isAuthFailure,
        statusCode,
      });
      await expect(
        generateOrganizationAIObject({
          organizationId: "org_1",
          schema: z.object({}),
          prompt: "Plan this import",
          timeout: 45_000,
          ...(maxRetries === undefined ? {} : { maxRetries }),
        })
      ).rejects.toBe(providerError);
    };

    test("warns about a retryable failure: one attempt of its own retry policy is not an incident", async () => {
      await failWith(503, true, 0);

      expect(mocks.loggerError).not.toHaveBeenCalled();
      expect(mocks.loggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: "org_1", statusCode: 503, isRetryable: true }),
        "Failed to generate organization AI object"
      );
      expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain("provider 503");
    });

    test("still logs a failure it will not retry as an error", async () => {
      await failWith(401, false, 0, true);

      expect(mocks.loggerWarn).not.toHaveBeenCalled();
      expect(mocks.loggerError).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: 401, isAuthFailure: true }),
        "Failed to generate organization AI object"
      );
    });

    test("leaves a caller that keeps the SDK's retries as it was: a 503 is an error", async () => {
      await failWith(503, true, undefined);

      expect(mocks.loggerWarn).not.toHaveBeenCalled();
      expect(mocks.loggerError).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: 503 }),
        "Failed to generate organization AI object"
      );
    });
  });

  test("logs which part of the AI configuration is wrong by field name, never the message", async () => {
    const { AIConfigurationError } = await import("@formbricks/ai");
    const configurationError = new AIConfigurationError(
      "providerNotConfigured",
      "AWS Bedrock credentials are incomplete",
      { provider: "aws", missingFields: ["AI_AWS_REGION"] }
    );
    mocks.generateObject.mockRejectedValueOnce(configurationError);

    await expect(generateOrganizationAIObject(objectInput())).rejects.toBe(configurationError);

    const [logged] = mocks.loggerError.mock.calls[0];
    expect(logged).toMatchObject({
      errorCode: "providerNotConfigured",
      configuration: { provider: "aws", missingFields: ["AI_AWS_REGION"] },
      errName: "AIConfigurationError",
    });
    expect(JSON.stringify(logged)).not.toContain("credentials are incomplete");
  });

  // ENG-3720: an AI SDK error carries the prompt (`requestBodyValues`, once per retry attempt) and the
  // model's output (`text`, `value`, and the messages built from them). The failure log must locate and
  // classify the failure without any of it — and the caller still gets the original error to branch on.
  describe("never logs what the AI call carried", () => {
    beforeEach(async () => {
      const actual = await vi.importActual<typeof import("@formbricks/ai")>("@formbricks/ai");
      mocks.classifyAIProviderError.mockImplementation(actual.classifyAIProviderError);
    });

    const expectCleanFailureLog = (error: Error) => {
      expect(mocks.loggerError).toHaveBeenCalledTimes(1);
      expect(mocks.loggerError.mock.calls[0][0]).toMatchObject({
        organizationId: "org_1",
        errName: error.name,
        errStack: expect.stringMatching(/^ +at \S.*(?:\n +at \S.*)*$/),
      });
      expect(findPlantedContent([mocks.loggerError.mock.calls, mocks.loggerWarn.mock.calls])).toBeUndefined();
    };

    test.each(LEAKY_AI_ERRORS)("text generation failing with %s", async (_, build) => {
      const error = build();
      mocks.generateText.mockRejectedValueOnce(error);

      await expect(
        generateOrganizationAIText({ organizationId: "org_1", prompt: "Translate this survey" })
      ).rejects.toBe(error);
      expectCleanFailureLog(error);
    });

    test.each(LEAKY_AI_ERRORS)("object generation failing with %s", async (_, build) => {
      const error = build();
      mocks.generateObject.mockRejectedValueOnce(error);

      await expect(generateOrganizationAIObject(objectInput())).rejects.toBe(error);
      expectCleanFailureLog(error);
    });

    test.each(LEAKY_AI_ERRORS)("a streamed generation whose completion fails with %s", async (_, build) => {
      const error = build();
      mocks.streamObject.mockResolvedValueOnce(streamResult(Promise.reject(error)));

      const result = await streamOrganizationAIObject(streamInput());

      await expect(result.completion).rejects.toBe(error);
      expectCleanFailureLog(error);
    });

    test("keeps the provider status and the retry outcome in the log", async () => {
      mocks.generateObject.mockRejectedValueOnce(buildRetryError());

      await expect(generateOrganizationAIObject(objectInput())).rejects.toThrow(/Failed after 3 attempts/);

      expect(mocks.loggerError.mock.calls[0][0]).toMatchObject({
        statusCode: 500,
        isRetryable: true,
        retryReason: "maxRetriesExceeded",
        retryAttempts: 3,
        lastErrName: "AI_APICallError",
      });
    });
  });

  describe("streamOrganizationAIObject", () => {
    test("a cancelled generation is not an error: no error log, and the rejection is untouched", async () => {
      // Stop and tab-close both land here. Logging them at error level pages someone for a user
      // doing exactly what the button offers.
      const abortError = new Error("The operation was aborted");
      abortError.name = "AbortError";
      mocks.streamObject.mockResolvedValueOnce(streamResult(Promise.reject(abortError)));

      const result = await streamOrganizationAIObject(streamInput());

      await expect(result.completion).rejects.toBe(abortError);
      expect(mocks.loggerError).not.toHaveBeenCalled();
      expect(mocks.classifyAIProviderError).not.toHaveBeenCalled();
    });

    test("an abort wrapped as a cause is recognised too", async () => {
      const abortError = new Error("The operation was aborted");
      abortError.name = "AbortError";
      const wrapped = new Error("stream failed", { cause: abortError });
      mocks.streamObject.mockResolvedValueOnce(streamResult(Promise.reject(wrapped)));

      const result = await streamOrganizationAIObject(streamInput());

      await expect(result.completion).rejects.toBe(wrapped);
      expect(mocks.loggerError).not.toHaveBeenCalled();
    });

    test("a real provider failure still logs and maps a 429", async () => {
      const quotaError = new Error("Resource exhausted");
      mocks.classifyAIProviderError.mockReturnValueOnce({
        statusCode: 429,
        isQuotaExhausted: true,
        isRetryable: true,
        retryAfterSeconds: 30,
      });
      mocks.streamObject.mockResolvedValueOnce(streamResult(Promise.reject(quotaError)));

      const result = await streamOrganizationAIObject(streamInput());

      await expect(result.completion).rejects.toMatchObject({
        name: "TooManyRequestsError",
        message: "ai_quota_exceeded",
        retryAfter: 30,
      });
      expect(mocks.loggerError).toHaveBeenCalled();
    });
  });

  describe("getAISmartToolsUnavailableReason", () => {
    const baseConfig = {
      organizationId: "org_1",
      isAISmartToolsEntitled: true,
      isAISmartToolsEnabled: true,
      isInstanceConfigured: true,
    };

    test("returns undefined when all checks pass", () => {
      expect(getAISmartToolsUnavailableReason(baseConfig)).toBeUndefined();
    });

    test("returns not_in_plan when smart tools entitlement is missing", () => {
      expect(getAISmartToolsUnavailableReason({ ...baseConfig, isAISmartToolsEntitled: false })).toBe(
        "not_in_plan"
      );
    });

    test("returns not_enabled when smart tools is disabled at org level", () => {
      expect(getAISmartToolsUnavailableReason({ ...baseConfig, isAISmartToolsEnabled: false })).toBe(
        "not_enabled"
      );
    });

    test("returns instance_not_configured when instance AI is missing", () => {
      expect(getAISmartToolsUnavailableReason({ ...baseConfig, isInstanceConfigured: false })).toBe(
        "instance_not_configured"
      );
    });
  });
});

import type { generateText as sdkGenerateText } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { getAiModel } from "./provider";
import { generateText } from "./text";
import type { TGenerateTextResult } from "./types";

const model = new MockLanguageModelV3({ provider: "google", modelId: "gemini-2.5-flash" });

const mocks = vi.hoisted(() => ({
  generateText:
    vi.fn<(...args: Parameters<typeof sdkGenerateText>) => Promise<Pick<TGenerateTextResult, "text">>>(),
  getAiModel: vi.fn<typeof getAiModel>(),
}));

vi.mock("ai", () => ({
  generateText: mocks.generateText,
}));

vi.mock("./provider", () => ({
  getAiModel: mocks.getAiModel,
}));

describe("packages/ai text helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAiModel.mockReturnValue(model);
    mocks.generateText.mockResolvedValue({
      text: "translated text",
    });
  });

  test("uses the configured provider model automatically when generating text", async () => {
    const environment = {
      AI_PROVIDER: "google",
      AI_MODEL: "gemini-2.5-flash",
    };

    const result = await generateText(
      {
        system: "Translate text.",
        prompt: "Hello world",
      },
      environment
    );

    expect(mocks.getAiModel).toHaveBeenCalledWith(environment);
    expect(mocks.generateText).toHaveBeenCalledWith({
      system: "Translate text.",
      prompt: "Hello world",
      model,
    });
    expect(result).toEqual({
      text: "translated text",
    });
  });

  test("applies wrapModel to the resolved model when provided", async () => {
    const wrappedModel = new MockLanguageModelV3({ provider: "wrapped", modelId: "model" });
    const wrapModel = vi.fn<NonNullable<Parameters<typeof generateText>[2]>>().mockReturnValue(wrappedModel);

    await generateText({ system: "Translate text.", prompt: "Hello world" }, undefined, wrapModel);

    expect(wrapModel).toHaveBeenCalledWith(model);
    expect(mocks.generateText).toHaveBeenCalledWith({
      system: "Translate text.",
      prompt: "Hello world",
      model: wrappedModel,
    });
  });
});

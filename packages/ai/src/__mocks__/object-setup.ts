import type { Output, generateText, streamText } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { vi } from "vitest";
import type { getAiModel } from "../provider";
import type { TGenerateTextResult, TStreamObjectResult } from "../types";

type OutputObjectOptions = Parameters<typeof Output.object>[0];

export type GeneratedObject = Partial<
  Pick<TGenerateTextResult, "reasoningText" | "warnings" | "request" | "providerMetadata">
> & {
  output: unknown;
  finishReason: TGenerateTextResult["finishReason"];
  response?: Partial<TGenerateTextResult["response"]>;
  usage: Partial<Omit<TGenerateTextResult["usage"], "outputTokenDetails">> & {
    outputTokenDetails?: Partial<TGenerateTextResult["usage"]["outputTokenDetails"]>;
  };
};

export const model = new MockLanguageModelV3({ provider: "test", modelId: "model" });

type StreamRequest = Parameters<typeof streamText>[0] & { onError: (event: { error: unknown }) => void };
type StreamResult = {
  partialOutputStream: TStreamObjectResult["partialObjectStream"];
  finishReason: Promise<GeneratedObject["finishReason"]>;
  usage: Promise<GeneratedObject["usage"]>;
  output: Promise<unknown>;
};

type Generate = (...args: Parameters<typeof generateText>) => Promise<GeneratedObject>;
type Stream = (request: StreamRequest) => StreamResult;
type ObjectOutput = (options: OutputObjectOptions) => OutputObjectOptions & { type: "object-output" };

const mocks = vi.hoisted(() => ({
  streamText: vi.fn<Stream>(),
  generateText: vi.fn<Generate>(),
  getAiModel: vi.fn<typeof getAiModel>(),
  outputObject: vi.fn<ObjectOutput>((options) => ({ type: "object-output", ...options })),
}));

vi.mock("ai", () => ({
  generateText: mocks.generateText,
  streamText: mocks.streamText,
  Output: {
    object: mocks.outputObject,
  },
}));

vi.mock("../provider", () => ({
  getAiModel: mocks.getAiModel,
}));

export { mocks };

import { APICallError, Output, streamText, wrapLanguageModel } from "ai";
import { AIOutputTokenLimitError, classifyAIProviderError } from "./errors";
import { buildObjectRequestFields } from "./object-request";
import { getAiModel } from "./provider";
import type {
  AIEnvironment,
  AIResolvedLanguageModel,
  TStreamObjectOptions,
  TStreamObjectResult,
} from "./types";

// The SDK substitutes a short exponential backoff for Retry-After values of a minute or more.
// Surface those as terminal quota errors instead of calling the provider before it permits a retry.
const SDK_RETRY_AFTER_LIMIT_SECONDS = 60;

function quotaDelay(error: unknown, deadline: number): number | undefined {
  if (!APICallError.isInstance(error) || !error.isRetryable || error.statusCode !== 429) return undefined;
  const seconds = classifyAIProviderError(error)?.retryAfterSeconds;
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return undefined;

  if (seconds >= SDK_RETRY_AFTER_LIMIT_SECONDS || Date.now() + seconds * 1000 >= deadline) {
    throw new APICallError({
      message: "Provider quota exceeded",
      url: error.url,
      requestBodyValues: undefined,
      statusCode: error.statusCode,
      responseHeaders: error.responseHeaders,
      isRetryable: false,
    });
  }
  return seconds;
}

// The SDK handles retries inside streamText. Its onError only sees the terminal failure, so observe
// individual attempts on the model, leaving backoff, timeout and cancellation to the SDK.
function observeQuotaWait(
  model: AIResolvedLanguageModel,
  notify: (seconds: number | null) => void,
  { maxRetries = 2, timeout }: Pick<TStreamObjectOptions, "maxRetries" | "timeout">
) {
  if (model.specificationVersion !== "v3") return model;

  const timeoutMs = typeof timeout === "number" ? timeout : timeout?.totalMs;
  const deadline = timeoutMs === undefined ? Infinity : Date.now() + timeoutMs;
  let attempts = 0;
  let waiting = false;
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v3",
      async wrapStream({ doStream }) {
        if (waiting) {
          waiting = false;
          notify(null);
        }
        attempts += 1;
        try {
          return await doStream();
        } catch (error) {
          const seconds = attempts <= maxRetries ? quotaDelay(error, deadline) : undefined;
          if (seconds !== undefined) {
            waiting = true;
            notify(seconds);
          }
          throw error;
        }
      },
    },
  });
}

/**
 * Streaming counterpart to `generateObject`, built the same way — `streamText` + `Output.object`
 * rather than the SDK's own `streamObject` — so both share one path for provider resolution,
 * model wrapping and structured-output semantics, including the request fields both derive from the
 * schema (`buildObjectRequestFields`): the schema in the system prompt for a provider that cannot
 * decode against it, and `strictSchema`.
 *
 * Resolves once the request is built, before the provider is reached: provider failures arrive on
 * `completion`, not on the returned promise. Async because a schema's JSON Schema can be a promise.
 */
export const streamObject = async <T = unknown>(
  options: TStreamObjectOptions<T>,
  environment?: AIEnvironment,
  wrapModel?: (model: AIResolvedLanguageModel) => AIResolvedLanguageModel
): Promise<TStreamObjectResult<T>> => {
  const {
    schema,
    schemaName,
    schemaDescription,
    output: _output,
    strictSchema: _strictSchema,
    onError,
    onQuotaWait,
    ...textOptions
  } = options;
  const resolved = getAiModel(environment) as AIResolvedLanguageModel;
  const model = wrapModel ? wrapModel(resolved) : resolved;
  const objectRequestFields = await buildObjectRequestFields(options, environment);

  // The real provider failure (APICallError / RetryError) reaches user code only through `onError`.
  // When no step was recorded the SDK rejects `finishReason` with a bare NoOutputGeneratedError,
  // which `classifyAIProviderError` cannot read a 429 out of — so capture the error here or the
  // quota mapping every caller relies on silently never fires.
  let providerError: unknown;

  const request = {
    ...textOptions,
    ...objectRequestFields,
    model: onQuotaWait ? observeQuotaWait(model, onQuotaWait, textOptions) : model,
    output: Output.object<T>({
      schema,
      name: schemaName,
      description: schemaDescription,
    }),
    onError: async (event: { error: unknown }) => {
      providerError ??= event.error;
      await onError?.(event);
    },
  } as Parameters<typeof streamText>[0];

  const result = streamText(request);

  // Must be read before anything else touches `result`: every promise-like getter routes through
  // `finalStep`, which calls `consumeStream()`, and the SDK's `teeStream()` reassigns `baseStream`
  // as it tees. Reading the partial stream after them loses chunks.
  const partialObjectStream = result.partialOutputStream as TStreamObjectResult<T>["partialObjectStream"];

  const completion = (async (): Promise<T> => {
    try {
      // Mirrors `generateObject`: with `output: Output.object(...)` the SDK only parses the output
      // when the generation finished with "stop"; on "length" the getter throws a bare
      // NoOutputGeneratedError, so raise the dedicated error first.
      if ((await result.finishReason) === "length") {
        const usage = await result.usage;
        throw new AIOutputTokenLimitError({
          maxOutputTokens: textOptions.maxOutputTokens,
          outputTokens: usage.outputTokens,
          reasoningTokens: usage.outputTokenDetails.reasoningTokens,
        });
      }

      return (await result.output) as T;
    } catch (error) {
      // `providerError` is only set when the stream carried an error part, so the token-limit error
      // thrown just above passes through unchanged.
      throw providerError ?? error;
    }
  })();

  // A caller may legitimately never await this — the client aborted, so only the partial stream was
  // ever consumed. Keep that from surfacing as an unhandled rejection while still handing back the
  // rejecting promise.
  completion.catch(() => undefined);

  return { partialObjectStream, completion };
};

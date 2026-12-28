import "./__mocks__/google-auth";
import { jsonSchema, stepCountIs, tool } from "ai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AIOutputTokenLimitError } from "./errors";
import { generateObject } from "./object";
import { resetLanguageModelCache } from "./provider";
import { streamObject } from "./stream-object";
import { generateText } from "./text";
import type { AIEnvironment, TGenerateTextOptions, TStreamObjectOptions } from "./types";

const google: AIEnvironment = {
  AI_PROVIDER: "google",
  AI_MODEL: "gemini-3.5-flash",
  AI_GOOGLE_CLOUD_PROJECT: "test-project",
  AI_GOOGLE_CLOUD_LOCATION: "eu",
};
const compatible: AIEnvironment = {
  AI_PROVIDER: "openai-compatible",
  AI_MODEL: "custom-model",
  AI_OPENAI_COMPATIBLE_BASE_URL: "https://llm.example.test/v1",
  AI_OPENAI_COMPATIBLE_API_KEY: "test-key",
  AI_OPENAI_COMPATIBLE_SUPPORTS_STRUCTURED_OUTPUTS: "1",
};
const oauthTokenUrl = "https://idp.example.test/oauth/token";
const compatibleOAuth: AIEnvironment = {
  ...compatible,
  AI_OPENAI_COMPATIBLE_API_KEY: undefined,
  AI_OPENAI_COMPATIBLE_AUTH_MODE: "oauth2-client-credentials",
  AI_OPENAI_COMPATIBLE_OAUTH_TOKEN_URL: oauthTokenUrl,
  AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_ID: "test-client",
  AI_OPENAI_COMPATIBLE_OAUTH_CLIENT_SECRET: "test-secret",
};
const schema = jsonSchema<{ label: string }>({
  type: "object",
  properties: { label: { type: "string" } },
  required: ["label"],
  additionalProperties: false,
});
const output = '{"label":"Product"}';

const googleResponse = (text: string, finishReason = "STOP") => ({
  candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason }],
  usageMetadata: {
    promptTokenCount: 10,
    candidatesTokenCount: 5,
    thoughtsTokenCount: 7,
    totalTokenCount: 22,
  },
});
const compatibleResponse = (text: string, streaming: boolean) => ({
  id: "test-completion",
  object: streaming ? "chat.completion.chunk" : "chat.completion",
  created: 1,
  model: "custom-model",
  choices: [
    {
      index: 0,
      ...(streaming ? { delta: { content: text } } : { message: { role: "assistant", content: text } }),
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
});

describe("provider HTTP contracts", () => {
  const requests: Request[] = [];
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    resetLanguageModelCache();
    requests.length = 0;
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /*
   * What each provider must receive on the wire, for a plain text call and for the object calls after it
   * (`structured`), and the usage it must report back.
   */
  const wire = {
    google: {
      request: (structured: boolean) => ({
        authorization: "Bearer test-token",
        url: expect.stringContaining(
          "https://aiplatform.eu.rep.googleapis.com/v1/projects/test-project/locations/eu/publishers/google/models/gemini-3.5-flash:"
        ) as string,
        body: {
          generationConfig: {
            temperature: 0,
            topP: 0.8,
            topK: 20,
            maxOutputTokens: 1200,
            thinkingConfig: { thinkingLevel: "medium" },
            ...(structured
              ? { responseMimeType: "application/json", responseSchema: { required: ["label"] } }
              : {}),
          },
        },
      }),
      usage: { outputTokens: 12, outputTokenDetails: { reasoningTokens: 7 } },
    },
    "openai-compatible": {
      request: (structured: boolean) => ({
        url: "https://llm.example.test/v1/chat/completions",
        body: {
          model: "custom-model",
          temperature: 0,
          top_p: 0.8,
          top_k: 20,
          max_tokens: 1200,
          ...(structured
            ? { response_format: { type: "json_schema", json_schema: { schema: { required: ["label"] } } } }
            : {}),
        },
      }),
      usage: {},
    },
  };

  test.each([
    ["google", google],
    ["openai-compatible", compatible],
  ] as const)(
    "%s preserves generation settings for text, objects and streams",
    async (provider, environment) => {
      fetchMock.mockImplementation(async (input, init) => {
        const request = new Request(input, init);
        requests.push(request);
        const body = (await request.clone().json()) as { stream?: boolean };
        const streaming = request.url.includes(":streamGenerateContent") || body.stream === true;
        const response =
          provider === "google" ? googleResponse(output) : compatibleResponse(output, streaming);
        return streaming
          ? new Response(
              `data: ${JSON.stringify(response)}\n\n${provider === "google" ? "" : "data: [DONE]\n\n"}`,
              {
                headers: { "content-type": "text/event-stream" },
              }
            )
          : Response.json(response);
      });

      const providerOptions: TGenerateTextOptions["providerOptions"] =
        provider === "google"
          ? { google: { thinkingConfig: { thinkingLevel: "medium" } } }
          : { openaiCompatible: { top_k: 20 } };
      const options = {
        prompt: "Label this cluster",
        temperature: 0,
        topP: 0.8,
        maxOutputTokens: 1200,
        maxRetries: 0,
        providerOptions,
        ...(provider === "google" ? { topK: 20 } : {}),
      };
      expect((await generateText(options, environment)).text).toBe(output);
      const result = await generateObject({ ...options, schema }, environment);
      expect(result.object).toEqual({ label: "Product" });
      const streamed = await streamObject({ ...options, schema }, environment);
      const partials = [];
      for await (const partial of streamed.partialObjectStream) {
        partials.push(partial);
      }
      expect(partials.at(-1)).toEqual({ label: "Product" });
      await expect(streamed.completion).resolves.toEqual({ label: "Product" });
      expect(requests).toHaveLength(3);

      for (const [index, request] of requests.entries()) {
        const sent = {
          url: request.url,
          authorization: request.headers.get("authorization"),
          body: (await request.json()) as unknown,
        };
        expect(sent).toMatchObject(wire[provider].request(index > 0));
      }
      expect(result.usage).toMatchObject(wire[provider].usage);
    }
  );

  test("OAuth model requests use the model dispatcher while token requests stay isolated", async () => {
    fetchMock.mockImplementation((input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      return Promise.resolve(
        Response.json(
          request.url === oauthTokenUrl
            ? { access_token: "oauth-access-token", token_type: "Bearer", expires_in: 600 }
            : compatibleResponse(output, false)
        )
      );
    });

    const result = await generateText({ prompt: "Label this cluster", maxRetries: 0 }, compatibleOAuth);

    expect(result.text).toBe(output);
    expect(requests.map((request) => request.url)).toEqual([
      oauthTokenUrl,
      "https://llm.example.test/v1/chat/completions",
    ]);
    expect(requests[1].headers.get("Authorization")).toBe("Bearer oauth-access-token");
    const tokenInit = fetchMock.mock.calls[0][1];
    const modelInit = fetchMock.mock.calls[1][1];
    expect(tokenInit).not.toHaveProperty("dispatcher");
    expect(modelInit).toHaveProperty("dispatcher.dispatch", expect.any(Function));
  });

  const openAIUrl = "https://api.openai.com/v1";
  const standard = { max_tokens: 1200, temperature: 0 };
  const reasoning = { max_completion_tokens: 1200 };

  describe("OpenAI output limit and temperature parameters", () => {
    test.each([
      ["api-key", "gpt-6-luna", openAIUrl, reasoning],
      ["api-key", "gpt-5.6-luna", "https://eu.api.openai.com/v1/", reasoning],
      ["api-key", "gpt-10", openAIUrl, reasoning],
      ["api-key", "o4-mini", openAIUrl, reasoning],
      ["api-key", "ft:gpt-6-luna:org::id", openAIUrl, reasoning],
      ["api-key", "gpt-4.1-mini", openAIUrl, standard],
      ["api-key", "gpt-4o-mini", openAIUrl, standard],
      ["api-key", "ft:gpt-4.1-mini:org::id", openAIUrl, standard],
      ["api-key", "Qwen/Qwen3-8B", "http://localhost:8000/v1", standard],
      ["api-key", "gpt-6-luna", "https://llm.example.test/v1", standard],
      ["api-key", "gpt-6-luna", "https://api.openai.com.example.test/v1", standard],
      ["oauth", "gpt-6-luna", openAIUrl, reasoning],
      ["oauth", "gpt-4.1-mini", openAIUrl, standard],
    ])("%s: %s at %s", async (auth, model, baseURL, expected) => {
      const environment: AIEnvironment = {
        ...(auth === "oauth" ? compatibleOAuth : compatible),
        AI_MODEL: model,
        AI_OPENAI_COMPATIBLE_BASE_URL: baseURL,
      };
      const bodies: Record<string, unknown>[] = [];
      fetchMock.mockImplementation(async (input, init) => {
        const request = new Request(input, init);
        if (request.url === oauthTokenUrl) {
          return Response.json({ access_token: "test-token", token_type: "Bearer", expires_in: 600 });
        }
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        return body.stream === true
          ? new Response(`data: ${JSON.stringify(compatibleResponse(output, true))}\n\ndata: [DONE]\n\n`, {
              headers: { "content-type": "text/event-stream" },
            })
          : Response.json(compatibleResponse(output, false));
      });
      const options = { prompt: "Label", schema, temperature: 0, maxOutputTokens: 1200, maxRetries: 0 };

      await generateObject(options, environment);
      await (
        await streamObject(options, environment)
      ).completion;

      const common = {
        model,
        messages: [{ role: "user", content: "Label" }],
        response_format: expect.objectContaining({ type: "json_schema" }) as unknown,
        ...expected,
      };
      // Exact bodies: an endpoint that needs no change must see no added, dropped or renamed field.
      expect(bodies).toEqual([common, { ...common, stream: true }]);
    });
  });

  test("Gemini defaults are left to the selected model when callers omit provider options", async () => {
    fetchMock.mockResolvedValue(Response.json(googleResponse(output)));
    await generateText({ prompt: "Label this cluster", temperature: 0 }, google);
    const [input, init] = fetchMock.mock.calls[0];
    const body = (await new Request(input, init).json()) as { generationConfig: Record<string, unknown> };
    expect(body.generationConfig.temperature).toBe(0);
    expect(body.generationConfig).not.toHaveProperty("thinkingConfig");
  });

  test("Gemini tool results retain the SDK thought signature on the next turn", async () => {
    const signature = "dGVzdC1zaWduYXR1cmU=";
    fetchMock.mockImplementation((input, init) => {
      requests.push(new Request(input, init));
      return Promise.resolve(
        Response.json(
          requests.length === 1
            ? {
                candidates: [
                  {
                    content: {
                      role: "model",
                      parts: [{ functionCall: { name: "lookup", args: {} }, thoughtSignature: signature }],
                    },
                    finishReason: "STOP",
                  },
                ],
              }
            : googleResponse("Done")
        )
      );
    });
    const result = await generateText(
      {
        prompt: "Look up the product label",
        stopWhen: stepCountIs(2),
        tools: {
          lookup: tool({
            inputSchema: jsonSchema<Record<string, never>>({ type: "object", properties: {} }),
            execute: () => ({ label: "Product" }),
          }),
        },
      },
      google
    );
    expect(result.text).toBe("Done");
    expect(requests).toHaveLength(2);
    const body = (await requests[1].json()) as { contents: Array<{ role: string; parts: unknown[] }> };
    expect(body.contents.find((content) => content.role === "model")).toEqual({
      role: "model",
      parts: [{ functionCall: { name: "lookup", args: {} }, thoughtSignature: signature }],
    });
    expect(body.contents.at(-1)?.parts[0]).toHaveProperty("functionResponse.name", "lookup");
  });

  test("Gemini truncation includes reasoning usage in the actionable output-limit error", async () => {
    fetchMock.mockResolvedValue(Response.json(googleResponse('{"label":', "MAX_TOKENS")));
    await expect(
      generateObject({ prompt: "Label", schema, maxOutputTokens: 12 }, google)
    ).rejects.toMatchObject({
      name: AIOutputTokenLimitError.name,
      details: { maxOutputTokens: 12, outputTokens: 12, reasoningTokens: 7 },
    });
  });

  test.each<Record<string, string>>([
    { "Retry-After": "30" },
    { "retry-after-ms": "30000" },
    { "Retry-After": "30", "retry-after-ms": "1000" },
  ])("streams report a provider wait and clear it on retry (%j)", async (headers) => {
    vi.useFakeTimers();
    try {
      fetchMock
        .mockResolvedValueOnce(Response.json({ error: { message: "quota" } }, { status: 429, headers }))
        .mockResolvedValueOnce(
          new Response(`data: ${JSON.stringify(compatibleResponse(output, true))}\n\ndata: [DONE]\n\n`, {
            headers: { "content-type": "text/event-stream" },
          })
        );
      const onQuotaWait = vi.fn<NonNullable<TStreamObjectOptions["onQuotaWait"]>>();
      const result = await streamObject({ prompt: "Label", schema, onQuotaWait }, compatible);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(onQuotaWait).toHaveBeenLastCalledWith(30);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(result.completion).resolves.toEqual({ label: "Product" });
      expect(onQuotaWait).toHaveBeenLastCalledWith(null);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    { seconds: 30, maxRetries: 0, timeout: 45_000 },
    { seconds: 60, maxRetries: 1, timeout: 90_000 },
    { seconds: 30, maxRetries: 1, timeout: 90_000, retryMs: "60000" },
    { seconds: 45, maxRetries: 1, timeout: 45_000 },
  ])(
    "a terminal 429 does not announce a retry or call the provider early (%j)",
    async ({ seconds, maxRetries, timeout, retryMs }) => {
      fetchMock.mockResolvedValue(
        Response.json(
          { error: { message: "quota" } },
          {
            status: 429,
            headers: { "Retry-After": String(seconds), ...(retryMs && { "retry-after-ms": retryMs }) },
          }
        )
      );
      const onQuotaWait = vi.fn<NonNullable<TStreamObjectOptions["onQuotaWait"]>>();
      const result = await streamObject(
        { prompt: "Label", schema, maxRetries, timeout, onQuotaWait },
        compatible
      );
      await expect(result.completion).rejects.toMatchObject({ statusCode: 429 });
      expect(onQuotaWait).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  test("Gemini streaming keeps the original quota error available to callers", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: { code: 429, message: "quota", status: "RESOURCE_EXHAUSTED" } }, { status: 429 })
    );
    const result = await streamObject({ prompt: "Label", schema, maxRetries: 0 }, google);
    await expect(result.completion).rejects.toMatchObject({ statusCode: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("cancelling a stream aborts the provider request without retrying", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Request cancelled", "AbortError");
    let requestSignal: AbortSignal | null | undefined;
    fetchMock.mockImplementation((_input, init) => {
      requestSignal = init?.signal;
      controller.abort(reason);
      return Promise.reject(reason);
    });
    const result = await streamObject({ prompt: "Label", schema, abortSignal: controller.signal }, google);
    await expect(result.completion).rejects.toBeDefined();
    expect(requestSignal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

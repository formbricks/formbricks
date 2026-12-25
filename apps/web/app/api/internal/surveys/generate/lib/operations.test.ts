import { LEAKY_AI_ERRORS, findPlantedContent } from "@/lib/ai/__mocks__/leaky-ai-errors";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import type { TV3SurveyGenerateBody } from "@/app/api/v3/surveys/generate/schemas";
import { toError } from "@/lib/utils/to-error";
import type { TSurveyGenerationStreamEvent } from "./events";
import { streamV3SurveyGeneration } from "./operations";

const mocks = vi.hoisted(() => ({
  requireV3WorkspaceAccess: vi.fn(),
  getSessionUserId: vi.fn(),
  assertOrganizationAIConfigured: vi.fn(),
  streamOrganizationAIObject: vi.fn(),
  assertV3SurveyGeneratePrompt: vi.fn(),
  buildV3SurveyCreatePayloadFromDraft: vi.fn(),
  capturePostHogEvent: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const aiTimeoutEnv = vi.hoisted(() => ({ multiplier: 1 }));

vi.mock("@/app/api/v3/lib/auth", () => ({ requireV3WorkspaceAccess: mocks.requireV3WorkspaceAccess }));
vi.mock("@/app/api/v3/surveys/lib/operations", () => ({ getSessionUserId: mocks.getSessionUserId }));
vi.mock("@/lib/ai/service", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertOrganizationAIConfigured: mocks.assertOrganizationAIConfigured,
  streamOrganizationAIObject: mocks.streamOrganizationAIObject,
}));
vi.mock("@/app/api/v3/surveys/generate/service", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertV3SurveyGeneratePrompt: mocks.assertV3SurveyGeneratePrompt,
  buildV3SurveyGenerationTracing: () => undefined,
  buildV3SurveyCreatePayloadFromDraft: mocks.buildV3SurveyCreatePayloadFromDraft,
}));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: mocks.capturePostHogEvent }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => mocks.log), error: vi.fn(), warn: vi.fn() },
}));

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

const body: TV3SurveyGenerateBody = {
  workspaceId: "workspace1",
  prompt: "Understand why new users stop during onboarding",
  type: "link",
};

const call = (signal?: AbortSignal) =>
  streamV3SurveyGeneration({
    req: new Request("http://localhost/api/internal/surveys/generate/stream", { method: "POST", signal }),
    authentication: { type: "session", session: { user: { id: "user1" } } } as never,
    body,
    requestId: "req_1",
    instance: "/api/internal/surveys/generate/stream",
  });

/** Drain an NDJSON response body into parsed events. */
const readEvents = async (response: Response) => {
  const text = await response.text();
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as TSurveyGenerationStreamEvent);
};

/** A generation that streams nothing until the provider call is aborted, then fails as the AI SDK does. */
const hangUntilAborted = () => {
  mocks.streamOrganizationAIObject.mockImplementation(({ abortSignal }: { abortSignal: AbortSignal }) => {
    const aborted = new Promise<never>((_resolve, reject) => {
      abortSignal.addEventListener("abort", () => reject(toError(abortSignal.reason)), { once: true });
    });
    aborted.catch(() => undefined);
    return Promise.resolve({
      partialObjectStream: {
        // eslint-disable-next-line require-yield -- a stream that never yields, ended only by the abort
        async *[Symbol.asyncIterator]() {
          await aborted;
        },
      },
      completion: aborted,
    });
  });
};

const passedSignal = () =>
  mocks.streamOrganizationAIObject.mock.calls.at(-1)?.[0]?.abortSignal as AbortSignal | undefined;

const asyncIterable = <T>(items: T[]) => ({
  async *[Symbol.asyncIterator]() {
    for (const item of items) yield Promise.resolve(item);
  },
});

describe("streamV3SurveyGeneration", () => {
  afterEach(() => vi.useRealTimers());

  test.each([1, 3])("uses the shared survey timeout with multiplier %i", async (multiplier) => {
    aiTimeoutEnv.multiplier = multiplier;
    mocks.streamOrganizationAIObject.mockResolvedValue({
      partialObjectStream: asyncIterable([]),
      completion: Promise.resolve({ name: "Draft" }),
    });
    await readEvents(await call());
    expect(mocks.streamOrganizationAIObject).toHaveBeenCalledWith(
      expect.objectContaining({ timeout: 45_000 * multiplier })
    );
  });

  test.each(["AbortError", "TimeoutError"])(
    "reports %s from an active request as a terminal error",
    async (name) => {
      const failure = new DOMException("Delay was aborted", name);
      mocks.streamOrganizationAIObject.mockResolvedValue({
        partialObjectStream: asyncIterable([]),
        completion: Promise.reject(failure),
      });
      const events = await readEvents(await call());
      expect(events.at(-1)).toMatchObject({ type: "error", code: "ai_generation_failed" });
      expect(mocks.log.info).not.toHaveBeenCalledWith("AI survey generation aborted by the client");
    }
  );

  test("reports the provider wait and resumption before the first draft", async () => {
    mocks.streamOrganizationAIObject.mockImplementationOnce(
      ({ onQuotaWait }: { onQuotaWait: (seconds: number | null) => void }) => {
        onQuotaWait(30);
        return {
          partialObjectStream: {
            async *[Symbol.asyncIterator]() {
              onQuotaWait(null);
              yield Promise.resolve({ name: "Draft" });
            },
          },
          completion: Promise.resolve({ name: "Draft" }),
        };
      }
    );

    const events = await readEvents(await call());

    expect(events.slice(0, 4)).toEqual([
      { type: "start", requestId: "req_1" },
      { type: "quota_wait", seconds: 30 },
      { type: "quota_wait", seconds: null },
      { type: "partial", seq: 1, draft: { name: "Draft" } },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "done" });
  });

  test("keeps an idle stream alive and clears its heartbeat when cancelled", async () => {
    vi.useFakeTimers();
    hangUntilAborted();
    const response = await call();
    const reader = response.body!.getReader();
    const decode = (value: Uint8Array | undefined) =>
      JSON.parse(new TextDecoder().decode(value)) as TSurveyGenerationStreamEvent;
    expect(decode((await reader.read()).value)).toMatchObject({ type: "start" });
    await vi.advanceTimersByTimeAsync(9_999);
    await vi.advanceTimersByTimeAsync(1);
    expect(decode((await reader.read()).value)).toEqual({ type: "heartbeat" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(decode((await reader.read()).value)).toEqual({ type: "heartbeat" });
    await reader.cancel();
    await vi.advanceTimersByTimeAsync(0);
    expect(passedSignal()?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("clears its heartbeat after completing a draft", async () => {
    vi.useFakeTimers();
    mocks.streamOrganizationAIObject.mockResolvedValue({
      partialObjectStream: asyncIterable([]),
      completion: Promise.resolve({ name: "Draft" }),
    });
    expect((await readEvents(await call())).at(-1)).toMatchObject({ type: "done" });
    expect(vi.getTimerCount()).toBe(0);
  });

  beforeEach(() => {
    aiTimeoutEnv.multiplier = 1;
    vi.clearAllMocks();
    mocks.requireV3WorkspaceAccess.mockResolvedValue({
      organizationId: "org1",
      workspaceId: "workspace1",
    });
    mocks.getSessionUserId.mockReturnValue("user1");
    mocks.assertOrganizationAIConfigured.mockResolvedValue({ isInstanceConfigured: true });
    mocks.buildV3SurveyCreatePayloadFromDraft.mockReturnValue({
      language: "en-US",
      payload: { name: "Onboarding" },
      validation: { valid: true, invalid_params: [], languages: [] },
    });
  });

  test("answers with problem+json and never opens a stream when AI is not entitled", async () => {
    // The invariant the whole design turns on: once a 200 with a body has begun there is no way back
    // to an RFC 9457 response, so every guard has to run before the first byte.
    mocks.assertOrganizationAIConfigured.mockRejectedValueOnce(
      new OperationNotAllowedError("ai_smart_tools_disabled")
    );

    const response = await call();

    // The exact code is error-mapping.test.ts's business; what matters here is that it is a problem
    // response at all, which is only possible because no body had been opened.
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.headers.get("Content-Type")).toContain("application/problem+json");
    expect(mocks.streamOrganizationAIObject).not.toHaveBeenCalled();
  });

  test("answers with problem+json when the prompt is rejected", async () => {
    mocks.assertV3SurveyGeneratePrompt.mockImplementationOnce(() => {
      throw new OperationNotAllowedError("ai_smart_tools_disabled");
    });

    const response = await call();

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mocks.streamOrganizationAIObject).not.toHaveBeenCalled();
  });

  test("streams start, partials and done as NDJSON", async () => {
    mocks.streamOrganizationAIObject.mockResolvedValue({
      partialObjectStream: asyncIterable([{ name: "Onboarding" }]),
      completion: Promise.resolve({ name: "Onboarding", blocks: [] }),
    });

    const response = await call();

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/x-ndjson; charset=utf-8");
    // Set for self-hosters behind nginx, where proxy_buffering would hold the whole response.
    expect(response.headers.get("X-Accel-Buffering")).toBe("no");

    const events = await readEvents(response);
    // Two partials: the streamed chunk, then the completed draft as the final snapshot.
    expect(events.map((event) => event.type)).toEqual(["start", "partial", "partial", "done"]);
    expect(events.at(-1)).toMatchObject({ language: "en-US", payload: { name: "Onboarding" } });
    expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
      "user1",
      "ai_survey_generated",
      expect.objectContaining({ streamed: true }),
      expect.anything()
    );
  });

  test("the final partial carries the completed draft, not the last streamed chunk", async () => {
    // The partial stream yields DeepPartials: the last one can be missing fields the finished object
    // has. The review step renders this draft while saving uses the payload, so a stale final
    // snapshot means the two disagree about what the survey contains.
    mocks.streamOrganizationAIObject.mockResolvedValue({
      partialObjectStream: asyncIterable([{ name: "Onboarding", blocks: [{ name: "Block" }] }]),
      completion: Promise.resolve({
        name: "Onboarding",
        blocks: [{ name: "Block", questions: [{ type: "openText", headline: "How was it?" }] }],
      }),
    });

    const events = await readEvents(await call());
    const partials = events.filter((event) => event.type === "partial");

    expect(partials.at(-1)?.draft).toEqual({
      name: "Onboarding",
      blocks: [{ name: "Block", questions: [{ type: "openText", headline: "How was it?" }] }],
    });
  });

  test("a generation that streams no partials still sends the draft to render", async () => {
    // A provider that returns its object in one final chunk yields nothing from the partial stream.
    mocks.streamOrganizationAIObject.mockResolvedValue({
      partialObjectStream: asyncIterable([]),
      completion: Promise.resolve({
        name: "Onboarding",
        blocks: [{ name: "Block", questions: [{ type: "openText", headline: "How was it?" }] }],
      }),
    });

    const events = await readEvents(await call());

    expect(events.map((event) => event.type)).toEqual(["start", "partial", "done"]);
  });

  test("a request that was already aborted starts the generation cancelled", async () => {
    // An abort that has already fired is never replayed to a listener registered afterwards, so a
    // client that disconnected during the entitlement checks would be billed for a full generation.
    mocks.streamOrganizationAIObject.mockResolvedValue({
      partialObjectStream: asyncIterable([]),
      completion: Promise.resolve({ name: "Onboarding", blocks: [] }),
    });

    const controller = new AbortController();
    controller.abort();

    await call(controller.signal);

    const requestSignal = mocks.streamOrganizationAIObject.mock.calls.at(-1)?.[0]?.abortSignal;
    expect(requestSignal?.aborted).toBe(true);
  });

  test("reports a mid-generation failure in band and still closes cleanly", async () => {
    // controller.error() would truncate the body and the client would see a bare network failure
    // with none of the code this event exists to carry.
    mocks.streamOrganizationAIObject.mockResolvedValue({
      partialObjectStream: asyncIterable([{ name: "Onboarding" }]),
      completion: Promise.reject(new Error("provider exploded")),
    });

    const response = await call();
    const events = await readEvents(response);

    expect(response.status).toBe(200);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "ai_generation_failed" });
    expect(mocks.capturePostHogEvent).not.toHaveBeenCalled();
  });

  test("Stop aborts the provider call, and the stream ends without done or an error", async () => {
    // A user pressing Stop is not an incident: nothing is logged as an error, and no error event is sent.
    hangUntilAborted();
    const client = new AbortController();

    const response = await call(client.signal);
    const events = readEvents(response);
    await vi.waitFor(() => expect(mocks.streamOrganizationAIObject).toHaveBeenCalled());
    client.abort();

    const types = (await events).map((event) => event.type);
    expect(types).not.toContain("done");
    expect(types).not.toContain("error");
    expect(passedSignal()?.aborted).toBe(true);
    expect(mocks.log.error).not.toHaveBeenCalled();
    expect(mocks.log.info).toHaveBeenCalledWith("AI survey generation aborted by the client");
  });

  test("a client cancelling the body aborts the provider call too", async () => {
    // Next can cancel the body before the request signal fires; the cancel alone has to stop the spend.
    hangUntilAborted();

    const response = await call();
    await vi.waitFor(() => expect(mocks.streamOrganizationAIObject).toHaveBeenCalled());
    await response.body?.cancel();

    expect(passedSignal()?.aborted).toBe(true);
  });

  test("logs a mid-generation failure by name and frames, never the message that can echo the prompt", async () => {
    mocks.streamOrganizationAIObject.mockResolvedValue({
      partialObjectStream: asyncIterable([]),
      completion: Promise.reject(new Error("model output: secret-from-the-prompt")),
    });

    await readEvents(await call());

    expect(mocks.log.error).toHaveBeenCalledWith(
      expect.objectContaining({
        errName: "Error",
        errStack: expect.stringMatching(/^ +at \S.*(?:\n +at \S.*)*$/),
      }),
      "AI survey generation stream failed"
    );
    expect(JSON.stringify(mocks.log.error.mock.calls)).not.toContain("secret-from-the-prompt");
  });

  // ENG-3720: the completion rejects with the AI SDK's own error, which carries the prompt and the
  // model's output in its message and fields.
  test.each(LEAKY_AI_ERRORS)(
    "logs a mid-generation failure with %s without what the call carried",
    async (_, build) => {
      const error = build();
      const completion = Promise.reject(error);
      completion.catch(() => undefined);
      mocks.streamOrganizationAIObject.mockResolvedValue({
        partialObjectStream: asyncIterable([]),
        completion,
      });

      const events = await readEvents(await call());

      expect(events.at(-1)).toMatchObject({ type: "error", code: "ai_generation_failed" });
      expect(mocks.log.error).toHaveBeenCalledWith(
        expect.objectContaining({
          errName: error.name,
          errStack: expect.stringMatching(/^ +at \S.*(?:\n +at \S.*)*$/),
        }),
        "AI survey generation stream failed"
      );
      expect(findPlantedContent(mocks.log.error.mock.calls)).toBeUndefined();
    }
  );
});

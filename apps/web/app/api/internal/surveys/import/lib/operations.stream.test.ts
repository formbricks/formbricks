import {
  FILE_CONTENT_MARKER,
  aiTimeoutEnv,
  allLogged,
  body,
  call,
  importResult,
  mocks,
  readEvents,
} from "./__mocks__/operations-setup";
import { APICallError } from "ai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { toError } from "@/lib/utils/to-error";
import { openedUploads } from "@/modules/survey/import/core/__fixtures__/in-process-upload";
import { SurveyImportFailedError, SurveyImportTimeoutError } from "@/modules/survey/import/core/errors";
import type { TSurveyImportResult } from "@/modules/survey/import/core/lane";
import { SURVEY_IMPORT_DEADLINE_MS } from "@/modules/survey/import/limits";
import type { TRunQsfImportParams } from "@/modules/survey/import/qsf/pipeline";
import { SURVEY_IMPORT_HEARTBEAT_MS } from "./constants";

/** runQsfImport that reports its stages and never finishes until its signal aborts. */
const hangUntilAborted = () =>
  mocks.runQsfImport.mockImplementation(
    ({ signal, onProgress }: TRunQsfImportParams) =>
      new Promise((_resolve, reject) => {
        onProgress("ai");
        signal.addEventListener("abort", () => reject(toError(signal.reason)), { once: true });
      })
  );

describe("streamSurveyImport", () => {
  beforeEach(() => {
    aiTimeoutEnv.multiplier = 1;
    vi.clearAllMocks();
    openedUploads.length = 0;
    mocks.requireV3WorkspaceAccess.mockResolvedValue({
      organizationId: "org_1",
      workspaceId: body.workspaceId,
    });
    mocks.assertOrganizationAIConfigured.mockResolvedValue({ isInstanceConfigured: true });
    mocks.applyRateLimit.mockResolvedValue(undefined);
    mocks.prepareQsfImport.mockImplementation(mocks.realPrepareQsfImport);
    mocks.readFormbricksFile.mockImplementation(mocks.realReadFormbricksFile);
    mocks.runQsfImport.mockImplementation(async ({ onProgress }: TRunQsfImportParams) => {
      onProgress("ai");
      onProgress("assembling");
      return importResult;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("the stream", () => {
    test("streams start, each stage, then done with the draft and its report", async () => {
      const response = await call();

      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toContain("application/x-ndjson");
      await expect(readEvents(response)).resolves.toEqual([
        { type: "start", requestId: "req_1" },
        { type: "progress", stage: "reading" },
        { type: "progress", stage: "ai" },
        { type: "progress", stage: "assembling" },
        { type: "done", payload: importResult.payload, report: importResult.report },
      ]);
      expect(mocks.runQsfImport).toHaveBeenCalledWith(
        expect.objectContaining({
          prepared: expect.objectContaining({ fileName: "onboarding.qsf", surveyName: "Onboarding" }),
          workspaceId: body.workspaceId,
          organizationId: "org_1",
          userId: "user_1",
          deadlineMs: SURVEY_IMPORT_DEADLINE_MS,
        })
      );
    });

    test("logs the outcome and its numbers, never the file's content", async () => {
      await (await call()).text();

      expect(mocks.log.info).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: "done",
          fileBytes: new TextEncoder().encode(JSON.stringify(body.qsf)).length,
          questionCount: 1,
          inputTokens: 1200,
          outputTokens: 300,
          durationMs: expect.any(Number),
        }),
        "Survey import finished"
      );
      expect(allLogged()).not.toContain(FILE_CONTENT_MARKER);
    });

    test("repeats the current stage as a heartbeat while the AI call runs", async () => {
      vi.useFakeTimers();
      let finish: ((result: TSurveyImportResult) => void) | undefined;
      mocks.runQsfImport.mockImplementation(
        ({ onProgress }: TRunQsfImportParams) =>
          new Promise<TSurveyImportResult>((resolve) => {
            onProgress("ai");
            finish = resolve;
          })
      );

      const response = await call();
      const events = readEvents(response);
      await vi.advanceTimersByTimeAsync(SURVEY_IMPORT_HEARTBEAT_MS * 2);
      finish?.(importResult);
      await vi.advanceTimersByTimeAsync(0);

      expect((await events).map((event) => event.type === "progress" && event.stage)).toEqual([
        false,
        "reading",
        "ai",
        "ai",
        "ai",
        false,
      ]);
    });

    test("Stop aborts the import, and the stream ends without done or an error", async () => {
      hangUntilAborted();
      const client = new AbortController();

      const response = await call(client.signal);
      const events = readEvents(response);
      await vi.waitFor(() => expect(mocks.runQsfImport).toHaveBeenCalled());
      client.abort();

      const types = (await events).map((event) => event.type);
      expect(types).not.toContain("done");
      expect(types).not.toContain("error");
      const { signal } = mocks.runQsfImport.mock.calls[0][0] as TRunQsfImportParams;
      expect(signal.aborted).toBe(true);
      expect(mocks.log.info).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "aborted" }),
        "Survey import finished"
      );
    });

    test("a client cancelling the body aborts the import too", async () => {
      hangUntilAborted();

      const response = await call();
      await vi.waitFor(() => expect(mocks.runQsfImport).toHaveBeenCalled());
      await response.body?.cancel();

      const { signal } = mocks.runQsfImport.mock.calls[0][0] as TRunQsfImportParams;
      expect(signal.aborted).toBe(true);
    });

    test.each([1, 3])("stops at its scaled deadline (%i) and says so", async (multiplier) => {
      aiTimeoutEnv.multiplier = multiplier;
      vi.useFakeTimers();
      hangUntilAborted();

      const response = await call();
      const events = readEvents(response);
      expect(mocks.runQsfImport).toHaveBeenCalledWith(
        expect.objectContaining({ deadlineMs: SURVEY_IMPORT_DEADLINE_MS * multiplier })
      );
      await vi.advanceTimersByTimeAsync(SURVEY_IMPORT_DEADLINE_MS * multiplier - 1);
      expect(mocks.runQsfImport.mock.calls[0][0].signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect((await events).at(-1)).toMatchObject({ type: "error", code: "import_timed_out" });
      expect(mocks.log.info).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "timed_out", errorCode: "import_timed_out" }),
        "Survey import finished"
      );
    });

    test("reports a plan that ran out of time before any question was planned as a timeout", async () => {
      mocks.runQsfImport.mockRejectedValue(new SurveyImportTimeoutError());

      const events = await readEvents(await call());

      expect(events.at(-1)).toMatchObject({ type: "error", code: "import_timed_out" });
      expect(mocks.log.info).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "timed_out", errorCode: "import_timed_out" }),
        "Survey import finished"
      );
    });

    test("reports a mid-stream AI quota failure with Retry-After", async () => {
      mocks.runQsfImport.mockRejectedValue(new TooManyRequestsError("quota", 30));

      const events = await readEvents(await call());

      expect(events.at(-1)).toEqual(
        expect.objectContaining({ type: "error", code: "ai_quota_exceeded", retryAfter: 30 })
      );
    });

    test.each([
      ["nothing_importable", "import_nothing_importable"],
      ["too_many_questions", "import_too_large"],
    ] as const)(
      "answers a file with %s as %s, a warning about the file, not an incident",
      async (reason, code) => {
        mocks.runQsfImport.mockRejectedValue(new SurveyImportFailedError(reason));

        const events = await readEvents(await call());

        expect(events.at(-1)).toMatchObject({ type: "error", code });
        expect(mocks.log.warn).toHaveBeenCalledWith({ errorCode: code }, "Survey import refused the file");
        expect(mocks.log.error).not.toHaveBeenCalled();
      }
    );

    test("reports any other failure with a fixed message, and logs where it failed, never what it said", async () => {
      // Any error can carry file content in its message — the AI SDK's validation errors carry the
      // model's output — so no error message reaches the log, only its name and frames.
      mocks.runQsfImport.mockRejectedValue(
        new Error(`Failed on ${FILE_CONTENT_MARKER}\nsecond line\n    at ${FILE_CONTENT_MARKER} (looks:1:1)`)
      );

      const events = await readEvents(await call());

      expect(events.at(-1)).toMatchObject({ type: "error", code: "import_failed" });
      expect(JSON.stringify(events)).not.toContain(FILE_CONTENT_MARKER);
      expect(mocks.log.error).toHaveBeenCalledWith(
        expect.objectContaining({
          errName: "Error",
          errStack: expect.stringMatching(/^ +at \S.*(?:\n +at \S.*)*$/),
        }),
        "Survey import failed"
      );
      expect(allLogged()).not.toContain(FILE_CONTENT_MARKER);
      expect(allLogged()).not.toContain("second line");
    });

    test("logs no frames when the message changed after the stack was taken, rather than risk a line of it", async () => {
      const error = new Error(`Failed\n    at ${FILE_CONTENT_MARKER} (looks:1:1)`);
      void error.stack; // V8 writes the header from the message as it is now.
      error.message = "rewritten";
      mocks.runQsfImport.mockRejectedValue(error);

      await (await call()).text();

      expect(mocks.log.error).toHaveBeenCalledWith(
        expect.not.objectContaining({ errStack: expect.anything() }),
        "Survey import failed"
      );
      expect(allLogged()).not.toContain(FILE_CONTENT_MARKER);
    });

    test("keeps the frames of Node's own coded errors, such as a write to a closed stream", async () => {
      // Node writes the code into the header; Vitest rewrites stacks without it, so the header is set
      // here as Node prints it for an enqueue on a closed stream.
      const closedWrite = Object.assign(new TypeError("Invalid state: Controller is already closed"), {
        code: "ERR_INVALID_STATE",
      });
      closedWrite.stack = [
        "TypeError [ERR_INVALID_STATE]: Invalid state: Controller is already closed",
        "    at ReadableStreamDefaultController.enqueue (node:internal/webstreams/readablestream:1077:13)",
        "    at emit (/app/apps/web/app/api/internal/surveys/import/lib/operations.ts:1:1)",
      ].join("\n");
      mocks.runQsfImport.mockRejectedValue(closedWrite);

      await (await call()).text();

      expect(mocks.log.error).toHaveBeenCalledWith(
        expect.objectContaining({
          errName: "TypeError",
          errStack: expect.stringContaining("operations.ts:1:1"),
        }),
        "Survey import failed"
      );
    });

    test("still reports and logs a failure whose message is not a string", async () => {
      const error = new Error("boom");
      Object.defineProperty(error, "message", { value: undefined });
      mocks.runQsfImport.mockRejectedValue(error);

      const events = await readEvents(await call());

      expect(events.at(-1)).toMatchObject({ type: "error", code: "import_failed" });
      expect(mocks.log.error).toHaveBeenCalledWith(
        expect.objectContaining({ errName: "Error" }),
        "Survey import failed"
      );
    });

    test("logs a provider error by name and status only, since its message can echo the prompt", async () => {
      mocks.runQsfImport.mockRejectedValue(
        new APICallError({
          message: `Provider rejected the prompt: ${FILE_CONTENT_MARKER}`,
          url: "https://provider.example/v1/chat",
          requestBodyValues: {},
          statusCode: 500,
        })
      );

      await (await call()).text();

      expect(mocks.log.error).toHaveBeenCalledWith(
        expect.objectContaining({ errName: "AI_APICallError", providerStatusCode: 500 }),
        "Survey import failed"
      );
      expect(allLogged()).not.toContain(FILE_CONTENT_MARKER);
    });
  });
});

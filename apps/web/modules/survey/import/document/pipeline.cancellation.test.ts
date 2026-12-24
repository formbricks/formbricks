import { prepareFixture, run } from "./__mocks__/pipeline-setup";
import { describe, expect, test, vi } from "vitest";
import { getAITimeoutMs } from "@/lib/ai/timeout";
import { toError } from "@/lib/utils/to-error";
import type { TImportPlanGenerate } from "../core/ai-plan";
import { SurveyImportTimeoutError } from "../core/errors";
import { SURVEY_IMPORT_DOCUMENT_CALL_TIMEOUT_MS } from "../limits";
import { loadRecordedDocumentPlan, recordedDocumentGenerate } from "./__fixtures__/recorded-plans";
import type { TRunDocumentImportParams } from "./pipeline";

describe("runDocumentImport: cancellation and time", () => {
  const prepared = () => prepareFixture("library-short.xlsx");
  const plan = () => loadRecordedDocumentPlan("library-short.xlsx");

  test("an import stopped before it starts asks the model nothing", async () => {
    const controller = new AbortController();
    controller.abort(new Error("Stopped"));
    const generate = vi.fn(recordedDocumentGenerate(plan()));

    await expect(run(prepared(), generate, { signal: controller.signal })).rejects.toThrow("Stopped");
    expect(generate).not.toHaveBeenCalled();
  });

  test("a Stop while the model plans ends the import before anything is assembled", async () => {
    const controller = new AbortController();
    const onProgress = vi.fn<TRunDocumentImportParams["onProgress"]>();
    const generate = recordedDocumentGenerate(plan(), () => {
      controller.abort(new Error("Stopped"));
      return undefined;
    });

    await expect(run(prepared(), generate, { signal: controller.signal, onProgress })).rejects.toThrow(
      "Stopped"
    );
    expect(onProgress.mock.calls.map(([stage]) => stage)).toEqual(["ai"]);
  });

  test("an import with no time left to plan anything took too long", async () => {
    const generate = vi.fn(recordedDocumentGenerate(plan()));

    await expect(run(prepared(), generate, { deadlineMs: 1_000 })).rejects.toBeInstanceOf(
      SurveyImportTimeoutError
    );
    expect(generate).not.toHaveBeenCalled();
  });

  test("each call is given the time left before the deadline, less what assembly needs", async () => {
    const timeouts: number[] = [];
    await run(
      prepared(),
      recordedDocumentGenerate(plan(), (request) => {
        timeouts.push(request.timeout);
        return undefined;
      }),
      { deadlineMs: 20_000 }
    );

    expect(timeouts.length).toBeGreaterThan(0);
    expect(Math.max(...timeouts)).toBeLessThanOrEqual(15_000);
  });

  test("with time to spare, each call gets a document call's own budget, shorter than a Qualtrics call's", async () => {
    const timeouts: number[] = [];
    await run(
      prepared(),
      recordedDocumentGenerate(plan(), (request) => {
        timeouts.push(request.timeout);
        return undefined;
      })
    );

    expect(new Set(timeouts)).toEqual(new Set([getAITimeoutMs(SURVEY_IMPORT_DOCUMENT_CALL_TIMEOUT_MS)]));
  });

  test("a call that times out on every line leaves nothing to assemble: the import took too long", async () => {
    const generate: TImportPlanGenerate = (request) =>
      new Promise((_resolve, reject) => {
        const timer = setTimeout(
          () => reject(Object.assign(new Error("timed out"), { name: "TimeoutError" })),
          1
        );
        request.abortSignal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(toError(request.abortSignal.reason));
        });
      });

    await expect(run(prepared(), generate)).rejects.toBeInstanceOf(SurveyImportTimeoutError);
  });
});

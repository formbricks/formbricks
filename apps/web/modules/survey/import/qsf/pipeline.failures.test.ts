import { WORKSPACE_ID, answerFrom, elementsOf, mocks, run } from "./__mocks__/pipeline-setup";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AIOutputTokenLimitError } from "@formbricks/ai";
import { toError } from "@/lib/utils/to-error";
import { SurveyImportFailedError, SurveyImportTimeoutError } from "../core/errors";
import { loadQsfFixture } from "./__fixtures__/load-fixture";
import { loadRecordedPlan, recordedGenerate, timedGenerate } from "./__fixtures__/recorded-plans";
import type { TQsfPlanGenerate } from "./ai-plan";
import { runQsfImport } from "./pipeline";
import { prepareQsfImport } from "./prepare";

describe("runQsfImport on recorded plans", () => {
  test("retries what a plan got wrong, once, and drops what is still wrong", async () => {
    const hostile = loadRecordedPlan("hostile");
    const recorded = recordedGenerate(loadRecordedPlan("simple.qsf"));
    let calls = 0;
    mocks.generateOrganizationAIObject.mockImplementation(
      async (request: Parameters<TQsfPlanGenerate>[0]) => {
        calls += 1;
        if (calls === 1) return { object: hostile };
        // The retry gets QID1 to QID3 right; QID4 and QID5 stay wrong.
        const fixed = await recorded(request);
        const object = fixed.object as { questions: { ref: string }[] };
        return {
          ...fixed,
          object: {
            ...object,
            questions: object.questions.filter((question) => !["QID4", "QID5"].includes(question.ref)),
          },
        };
      }
    );

    const result = await run("simple.qsf");

    expect(calls).toBe(2);
    expect(elementsOf(result.payload).map((element) => element.code)).toEqual(["q1", "q2", "q3"]);
    expect(result.report.issues).toEqual([
      { code: "question_skipped", severity: "warning", questionTag: "Q4", params: { cause: "plan_invalid" } },
      { code: "question_skipped", severity: "warning", questionTag: "Q5", params: { cause: "plan_invalid" } },
    ]);
  });

  test("a page split across AI calls, or a question only the retry placed, still makes one block", async () => {
    const recorded = recordedGenerate(loadRecordedPlan("simple.qsf"));
    let calls = 0;
    mocks.generateOrganizationAIObject.mockImplementation(
      async (request: Parameters<TQsfPlanGenerate>[0]) => {
        calls += 1;
        // Read before the await: the halves run at the same time.
        const call = calls;
        // The whole page is too long for one call, so it is split in two; the first half then leaves
        // QID2 out, which only the retry places.
        if (call === 1) throw new AIOutputTokenLimitError({ maxOutputTokens: 8192 });
        const result = await recorded(request);
        if (call !== 2) return result;
        const object = result.object as { questions: { ref: string }[] };
        return {
          ...result,
          object: { ...object, questions: object.questions.filter((entry) => entry.ref !== "QID2") },
        };
      }
    );

    const result = await run("simple.qsf");

    expect(calls).toBe(4);
    expect(result.payload.blocks.map((block) => block.elements.map((element) => element.code))).toEqual([
      ["q1", "q2", "q3", "q4", "q5"],
    ]);
  });

  test("times out, not fails, when the deadline leaves no time for any AI call", async () => {
    answerFrom("simple.qsf");

    // 9.9 s for the whole import: 4.9 s for a call once assembly is reserved, under the 5 s minimum.
    const error = await run("simple.qsf", { deadlineMs: 9_900 }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SurveyImportTimeoutError);
    expect(mocks.generateOrganizationAIObject).not.toHaveBeenCalled();
  });

  test("fails as too large for the AI, not times out, when every call runs out of output tokens", async () => {
    mocks.generateOrganizationAIObject.mockRejectedValue(
      new AIOutputTokenLimitError({ maxOutputTokens: 8192 })
    );

    const error = await run("simple.qsf").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SurveyImportFailedError);
    expect((error as SurveyImportFailedError).reason).toBe("too_large_for_ai");
  });

  test("has nothing to import when the AI skips every question", async () => {
    mocks.generateOrganizationAIObject.mockResolvedValue({
      object: {
        blocks: [],
        questions: [],
        skipped: ["QID1", "QID2", "QID3", "QID4", "QID5"].map((ref) => ({ ref, reason: "No" })),
      },
    });

    const error = await run("simple.qsf").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SurveyImportFailedError);
    expect((error as SurveyImportFailedError).reason).toBe("nothing_importable");
  });

  test("drops an element the create would refuse, reports it and assembles again", async () => {
    answerFrom("simple.qsf");
    mocks.checkImportDraft.mockReturnValueOnce([
      { name: "blocks.0.elements.1.headline", reason: "The question is missing" },
    ]);

    const result = await run("simple.qsf");

    expect(elementsOf(result.payload).map((element) => element.code)).toEqual(["q1", "q3", "q4", "q5"]);
    expect(result.report.issues).toEqual([
      {
        code: "question_skipped",
        severity: "warning",
        questionTag: "Q2",
        params: { cause: "validation_failed" },
      },
    ]);
  });

  test.each([
    ["outside an element", [[{ name: "endings.0.label", reason: "r" }]]],
    [
      "twice",
      [
        [{ name: "blocks.0.elements.1.headline", reason: "r" }],
        [{ name: "blocks.0.elements.0.headline", reason: "r" }],
      ],
    ],
  ])("fails the import when the create would refuse the draft %s", async (_case, failures) => {
    answerFrom("simple.qsf");
    for (const failure of failures) mocks.checkImportDraft.mockReturnValueOnce(failure);

    const error = await run("simple.qsf").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SurveyImportFailedError);
    expect((error as SurveyImportFailedError).reason).toBe("draft_invalid");
  });

  test("asks about external URLs only for a survey with a redirect, and drops the redirect without them", async () => {
    answerFrom("simple.qsf");
    await run("simple.qsf");
    expect(mocks.getExternalUrlsPermission).not.toHaveBeenCalled();

    answerFrom("rich-text.qsf");
    mocks.getExternalUrlsPermission.mockResolvedValue(false);
    const result = await run("rich-text.qsf");

    expect(mocks.getExternalUrlsPermission).toHaveBeenCalledWith("org_1");
    expect(result.payload.endings.map((ending) => ending.type)).toEqual(["endScreen"]);
    expect(result.report.issues).toContainEqual({ code: "external_url_removed", severity: "warning" });
  });

  test("stops at once when the import was aborted before it started", async () => {
    const controller = new AbortController();
    controller.abort();
    const onProgress = vi.fn();

    await expect(run("simple.qsf", { signal: controller.signal, onProgress })).rejects.toThrow(
      "This operation was aborted"
    );
    expect(onProgress).not.toHaveBeenCalled();
    expect(mocks.generateOrganizationAIObject).not.toHaveBeenCalled();
  });

  test("passes Stop to the AI call and lets its abort through", async () => {
    const controller = new AbortController();
    mocks.generateOrganizationAIObject.mockImplementation(
      (request: Parameters<TQsfPlanGenerate>[0]) =>
        new Promise((_resolve, reject) => {
          request.abortSignal.addEventListener("abort", () => reject(toError(request.abortSignal.reason)), {
            once: true,
          });
          controller.abort(new DOMException("Stopped", "AbortError"));
        })
    );

    const error = await run("simple.qsf", { signal: controller.signal }).catch((caught: unknown) => caught);

    expect((error as DOMException).name).toBe("AbortError");
  });

  describe("with a model that takes time", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    test("finishes with a draft when one AI call runs past its own timeout, splitting that chunk", async () => {
      const prepared = prepareQsfImport(loadQsfFixture("large-150.qsf"), "large-150.qsf");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
      // The first chunk stalls past the 45 s call timeout; its halves and every other call take 20 s.
      mocks.generateOrganizationAIObject.mockImplementation(
        timedGenerate(loadRecordedPlan("large-150.qsf"), (refs) =>
          refs.includes("QID1") && refs.length === 20 ? Infinity : 20_000
        )
      );

      const settled = runQsfImport({
        prepared,
        workspaceId: WORKSPACE_ID,
        organizationId: "org_1",
        userId: "user_1",
        signal: new AbortController().signal,
        deadlineMs: 120_000,
        onProgress: vi.fn(),
      });
      await vi.advanceTimersByTimeAsync(130_000);
      const result = await settled;

      expect(result.report.summary.questions).toBe(150);
      expect(mocks.realCheckImportDraft(result.payload)).toEqual([]);
      expect(mocks.generateOrganizationAIObject).toHaveBeenCalledTimes(10);
    });
  });
});

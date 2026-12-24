/**
 * @vitest-environment jsdom
 */
import {
  formbricksFile,
  payload,
  qsfFile,
  references,
  renderImport,
  report,
  streamWith,
} from "./__mocks__/use-import-survey-setup";
import { act, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type { TSurveyImportStreamEvent } from "@/app/api/internal/surveys/import/lib/events";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import {
  SurveyImportRequestError,
  streamSurveyImportFile,
} from "@/modules/survey/import/lib/import-stream-client";
import {
  getStoredSkippedQuestions,
  readSkippedQuestionsSnapshot,
} from "@/modules/survey/import/lib/skipped-questions-store";
import { createSurveyFromImport } from "@/modules/survey/import/lib/survey-imports-client";
import { createV3Survey } from "@/modules/survey/list/lib/v3-surveys-client";

describe("useImportSurvey", () => {
  test("saves a reviewed draft without references through the import's create, under the review's key", async () => {
    vi.mocked(createSurveyFromImport).mockClear();
    streamWith([{ type: "done", payload, report }] as TSurveyImportStreamEvent[]);
    const { result } = renderImport();

    await act(async () => result.current.selectFile(qsfFile()));
    await waitFor(() => expect(result.current.status).toBe("review"));
    act(() => result.current.handleOpenInEditor());

    await waitFor(() => expect(createSurveyFromImport).toHaveBeenCalledTimes(1));
    const { workspaceId: _workspaceId, ...survey } = payload;
    expect(createSurveyFromImport).toHaveBeenCalledWith({ workspaceId: "w1", survey }, expect.any(String));
    expect(createV3Survey).not.toHaveBeenCalled();
  });

  test("keeps the questions the import skipped for the editor of the survey it created (ENG-7429)", async () => {
    window.localStorage.clear();
    const skipped = {
      code: "question_skipped",
      severity: "warning",
      questionTag: "Q4",
      questionText: "Please draw the route",
      params: { cause: "ai_skipped" },
    } as const;
    const onSuccess = vi.fn();
    streamWith([
      { type: "done", payload, report: { ...report, issues: [skipped] } },
    ] as TSurveyImportStreamEvent[]);
    const { result } = renderImport({ onSuccess });

    await act(async () => result.current.selectFile(qsfFile()));
    await waitFor(() => expect(result.current.status).toBe("review"));
    act(() => result.current.handleOpenInEditor());

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith("survey2"));
    expect(getStoredSkippedQuestions(readSkippedQuestionsSnapshot(), "survey2")).toMatchObject({
      count: 1,
      questions: [{ questionTag: "Q4", questionText: "Please draw the route" }],
    });
  });

  test("creates a Formbricks file's draft with its references, under one Idempotency-Key per review", async () => {
    vi.mocked(createSurveyFromImport)
      .mockRejectedValueOnce(new V3ApiError({ status: 503, detail: "busy", code: "service_unavailable" }))
      .mockResolvedValueOnce({ id: "survey2" });
    streamWith([{ type: "done", payload, report, references }] as TSurveyImportStreamEvent[]);
    const { result } = renderImport();

    await act(async () => result.current.selectFile(formbricksFile()));
    await waitFor(() => expect(result.current.status).toBe("review"));
    act(() => result.current.handleOpenInEditor());
    await waitFor(() => expect(createSurveyFromImport).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.status).toBe("review"));
    act(() => result.current.handleOpenInEditor());
    await waitFor(() => expect(createSurveyFromImport).toHaveBeenCalledTimes(2));

    const [[firstBody, firstKey], [secondBody, secondKey]] = vi.mocked(createSurveyFromImport).mock.calls;
    const { workspaceId: _workspaceId, ...survey } = payload;
    expect(firstBody).toEqual({ workspaceId: "w1", survey, references });
    expect(secondBody).toEqual(firstBody);
    expect(firstKey).toEqual(expect.any(String));
    // A retry of the same review is the same request: the server answers it with the same survey.
    expect(secondKey).toBe(firstKey);
    expect(createV3Survey).not.toHaveBeenCalled();
  });

  test("gives a new review a new Idempotency-Key", async () => {
    vi.mocked(createSurveyFromImport).mockClear();
    streamWith([{ type: "done", payload, report, references }] as TSurveyImportStreamEvent[]);
    const { result } = renderImport();

    for (let review = 0; review < 2; review++) {
      await act(async () => result.current.selectFile(formbricksFile()));
      await waitFor(() => expect(result.current.status).toBe("review"));
      act(() => result.current.handleOpenInEditor());
      await waitFor(() => expect(createSurveyFromImport).toHaveBeenCalledTimes(review + 1));
      act(() => result.current.pickAnotherFile());
    }

    const [[, firstKey], [, secondKey]] = vi.mocked(createSurveyFromImport).mock.calls;
    expect(secondKey).not.toBe(firstKey);
  });

  test("without Formbricks AI, imports a Formbricks file and refuses a Qualtrics export before uploading it", async () => {
    streamWith([{ type: "done", payload, report, references }] as TSurveyImportStreamEvent[]);
    const { result } = renderImport({ isAIAvailable: false });

    await act(async () => result.current.selectFile(qsfFile()));
    expect(result.current.errorCode).toBe("file_needs_ai");
    expect(streamSurveyImportFile).not.toHaveBeenCalled();

    await act(async () => result.current.selectFile(formbricksFile()));
    await waitFor(() => expect(result.current.status).toBe("review"));
  });

  test("keeps the fields a refused Formbricks file got wrong, for the dialog to list", async () => {
    const invalidParams = [
      { name: "file.survey.blocks.0.elements.0.headline", reason: "Missing required field 'headline'" },
    ];
    streamWith(
      [],
      new SurveyImportRequestError(
        new V3ApiError({
          status: 422,
          detail: "The Formbricks file is not valid.",
          code: "formbricks_file_invalid",
          invalid_params: invalidParams,
        }),
        null
      )
    );
    const { result } = renderImport();

    const fileSurvey = { blocks: [{ elements: [{ id: "q1", type: "openText" }] }] };
    const refused = new File([JSON.stringify({ formbricks: {}, survey: fileSurvey })], "survey.json");
    await act(async () => result.current.selectFile(refused));

    await waitFor(() => expect(result.current.errorCode).toBe("formbricks_file_invalid"));
    expect(result.current.invalidParams).toEqual(invalidParams);
    // The file's own survey, so the dialog can name the refused question by its text (ENG-7067).
    expect(result.current.refusalSurvey).toEqual(fileSurvey);

    act(() => result.current.pickAnotherFile());
    expect(result.current.invalidParams).toBeNull();
    expect(result.current.refusalSurvey).toBeNull();
  });

  test("drops a refusal whose file is still being read once another file is chosen", async () => {
    const fieldRefusal = new SurveyImportRequestError(
      new V3ApiError({
        status: 422,
        detail: "The Formbricks file is not valid.",
        code: "formbricks_file_invalid",
        invalid_params: [{ name: "file.survey.blocks.0.elements.0.headline", reason: "Required" }],
      }),
      null
    );
    const unsupported = new SurveyImportRequestError(
      new V3ApiError({ status: 415, detail: "Unsupported", code: "unsupported_media_type" }),
      null
    );
    let releaseSecond: () => void = () => undefined;
    vi.mocked(streamSurveyImportFile)
      .mockRejectedValueOnce(fieldRefusal)
      .mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          releaseSecond = resolve;
        });
        throw unsupported;
      });
    const { result } = renderImport();
    let finishRead: (text: string) => void = () => undefined;
    const slow = new File(["{}"], "first.json");
    slow.text = () =>
      new Promise<string>((resolve) => {
        finishRead = resolve;
      });

    await act(async () => result.current.selectFile(slow));
    // The user picks another file, which goes up while the first one's refusal is still reading the file.
    act(() => result.current.pickAnotherFile());
    await act(async () => result.current.selectFile(formbricksFile("second.json")));
    await act(() => Promise.resolve(finishRead('{"survey":{"blocks":[]}}')));
    await act(() => Promise.resolve(releaseSecond()));

    await waitFor(() => expect(result.current.errorCode).not.toBeNull());
    // The second file's refusal names no fields, so nothing from the first one may show under it.
    expect(result.current.invalidParams).toBeNull();
    expect(result.current.refusalSurvey).toBeNull();
  });

  test("names no survey for a refused file that is not JSON", async () => {
    streamWith(
      [],
      new SurveyImportRequestError(
        new V3ApiError({
          status: 422,
          detail: "The Formbricks file is not valid.",
          code: "formbricks_file_invalid",
          invalid_params: [{ name: "file.survey", reason: "Required" }],
        }),
        null
      )
    );
    const { result } = renderImport();

    await act(async () => result.current.selectFile(new File(["{not json"], "survey.json")));

    await waitFor(() => expect(result.current.errorCode).toBe("formbricks_file_invalid"));
    expect(result.current.refusalSurvey).toBeNull();
  });

  test("picking another file goes back to the drop zone", async () => {
    streamWith([{ type: "done", payload, report }] as TSurveyImportStreamEvent[]);
    const { result } = renderImport();

    await act(async () => result.current.selectFile(qsfFile()));
    await waitFor(() => expect(result.current.status).toBe("review"));
    act(() => result.current.pickAnotherFile());

    expect(result.current.status).toBe("idle");
    expect(result.current.file).toBeNull();
    expect(result.current.report).toBeNull();
    // Nothing is kept behind the drop zone, so closing the dialog now discards nothing.
    expect(result.current.hasUnsavedWork).toBe(false);
  });
});

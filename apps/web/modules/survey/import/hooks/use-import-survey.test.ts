/**
 * @vitest-environment jsdom
 */
import {
  excelCheck,
  formbricksFile,
  payload,
  qsfFile,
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

describe("useImportSurvey", () => {
  test("uploads the chosen file as it is, follows the stages and reviews the finished draft", async () => {
    streamWith([
      { type: "start", requestId: "r1" },
      { type: "progress", stage: "reading" },
      { type: "progress", stage: "ai" },
      { type: "progress", stage: "ai" },
      { type: "done", payload, report },
    ] as TSurveyImportStreamEvent[]);
    const { result } = renderImport();
    const file = qsfFile();

    await act(async () => result.current.selectFile(file));

    await waitFor(() => expect(result.current.status).toBe("review"));
    expect(vi.mocked(streamSurveyImportFile).mock.calls[0][0]).toEqual({ workspaceId: "w1", file });
    expect(vi.mocked(streamSurveyImportFile).mock.calls[0][0].file).toBe(file);
    expect(result.current.stage).toBe("ai");
    expect(result.current.draft.questions).toMatchObject([{ headline: "Hi", blockName: "Block 1" }]);
    expect(result.current.report).toEqual(report);
  });

  test("Stop returns a Qualtrics import to file selection without a review", async () => {
    streamWith([{ type: "progress", stage: "ai" }]);
    const { result } = renderImport();
    const file = qsfFile();

    await act(async () => result.current.selectFile(file));
    expect(result.current.status).toBe("generating");
    act(() => result.current.handleStop());

    expect(result.current.status).toBe("idle");
    expect(result.current.file?.name).toBe(file.name);
    expect(result.current.report).toBeNull();
  });

  test("refuses a file by its name or size without uploading it", async () => {
    const { result } = renderImport();

    await act(async () => result.current.selectFile(qsfFile("{}", "survey.pdf")));
    expect(result.current.errorCode).toBe("file_wrong_extension");

    await act(async () => result.current.selectFile(qsfFile("", "survey.qsf")));
    expect(result.current.errorCode).toBe("file_empty");

    expect(result.current.status).toBe("idle");
    expect(streamSurveyImportFile).not.toHaveBeenCalled();
  });

  test("without AI, uploads an Excel file only once it reads as an Excel export", async () => {
    streamWith([{ type: "start", requestId: "r1" }] as TSurveyImportStreamEvent[]);
    const { result } = renderImport({ isAIAvailable: false });
    const sheet = new File(["sheet"], "Survey.xlsx");

    excelCheck.getExcelExportFileKind.mockResolvedValueOnce("other");
    await act(async () => result.current.selectFile(sheet));
    await waitFor(() => expect(result.current.errorCode).toBe("file_needs_ai"));
    expect(streamSurveyImportFile).not.toHaveBeenCalled();

    excelCheck.getExcelExportFileKind.mockResolvedValueOnce("translations");
    await act(async () => result.current.selectFile(sheet));
    await waitFor(() => expect(result.current.errorCode).toBe("file_translations_workbook"));
    expect(streamSurveyImportFile).not.toHaveBeenCalled();

    excelCheck.getExcelExportFileKind.mockResolvedValueOnce("export");
    await act(async () => result.current.selectFile(sheet));
    await waitFor(() => expect(streamSurveyImportFile).toHaveBeenCalledTimes(1));
    expect(excelCheck.getExcelExportFileKind).toHaveBeenCalledWith(sheet);
    expect(result.current.errorCode).toBeNull();
  });

  test("without AI, drops the answer for an Excel file once another file was chosen", async () => {
    streamWith([{ type: "start", requestId: "r1" }] as TSurveyImportStreamEvent[]);
    const { result } = renderImport({ isAIAvailable: false });
    let answer: (kind: string) => void = () => undefined;
    excelCheck.getExcelExportFileKind.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));

    act(() => {
      void result.current.selectFile(new File(["sheet"], "Survey.xlsx"));
    });
    await act(async () => result.current.selectFile(formbricksFile()));
    await act(() => Promise.resolve(answer("export")));

    await waitFor(() => expect(streamSurveyImportFile).toHaveBeenCalledTimes(1));
    expect(vi.mocked(streamSurveyImportFile).mock.calls[0][0].file.name).toBe(
      "Onboarding NPS.formbricks.json"
    );
    expect(result.current.errorCode).toBeNull();
  });

  test("without AI, hands the drop zone the Excel read, and uploads nothing once the dialog closed", async () => {
    streamWith([{ type: "start", requestId: "r1" }] as TSurveyImportStreamEvent[]);
    const { result, unmount } = renderImport({ isAIAvailable: false });
    let answer: (kind: string) => void = () => undefined;
    excelCheck.getExcelExportFileKind.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));

    let reading: Promise<void> | undefined;
    act(() => {
      reading = result.current.selectFile(new File(["sheet"], "Survey.xlsx"));
    });
    // The drop zone shows it is reading while this is pending.
    expect(reading).toBeInstanceOf(Promise);
    unmount();
    answer("export");
    await reading;

    expect(streamSurveyImportFile).not.toHaveBeenCalled();
  });

  test("with AI, uploads an Excel file without reading it first", async () => {
    streamWith([{ type: "start", requestId: "r1" }] as TSurveyImportStreamEvent[]);
    const { result } = renderImport();

    await act(async () => result.current.selectFile(new File(["sheet"], "questions.xlsx")));

    await waitFor(() => expect(streamSurveyImportFile).toHaveBeenCalledTimes(1));
    expect(excelCheck.getExcelExportFileKind).not.toHaveBeenCalled();
  });

  test("leaves the content to the server: a .qsf that is not JSON is uploaded, and its 415 shown", async () => {
    streamWith(
      [],
      new SurveyImportRequestError(
        new V3ApiError({
          status: 415,
          detail: "This kind of file cannot be imported yet",
          code: "unsupported_media_type",
          invalid_params: [
            {
              name: "file",
              reason: "This kind of file cannot be imported yet",
              code: "file_type_unsupported",
              identifier: "csv",
            },
          ],
        }),
        null
      )
    );
    const { result } = renderImport();

    await act(async () => result.current.selectFile(qsfFile("not json")));

    await waitFor(() => expect(result.current.errorCode).toBe("file_type_unsupported"));
    expect(streamSurveyImportFile).toHaveBeenCalledTimes(1);
  });

  test("turns a refusal into the dialog's code and keeps its Retry-After", async () => {
    streamWith(
      [],
      new SurveyImportRequestError(
        new V3ApiError({ status: 429, detail: "wait", code: "too_many_requests" }),
        42
      )
    );
    const { result } = renderImport();

    await act(async () => result.current.selectFile(qsfFile()));

    await waitFor(() => expect(result.current.errorCode).toBe("too_many_requests"));
    expect(result.current.retryAfterSeconds).toBe(42);
    expect(result.current.status).toBe("idle");
  });

  test("tells a file outgrowing the JSON budget apart from other refusals", async () => {
    streamWith(
      [],
      new SurveyImportRequestError(
        new V3ApiError({
          status: 422,
          detail: "The file is past one of the import's limits.",
          code: "unprocessable_content",
          invalid_params: [
            {
              name: "file.SurveyElements.0.Payload.ChoiceOrder",
              reason: "Too big",
              code: "file_limit_exceeded",
              identifier: "array_items",
            },
          ],
        }),
        null
      )
    );
    const { result } = renderImport();

    await act(async () => result.current.selectFile(qsfFile()));

    await waitFor(() => expect(result.current.errorCode).toBe("file_too_complex"));
  });

  test("reports AI switched off since the page loaded, so the dialog shows the shared alert", async () => {
    streamWith(
      [],
      new SurveyImportRequestError(
        new V3ApiError({ status: 403, detail: "off", code: "ai_smart_tools_disabled" }),
        null
      )
    );
    const { result } = renderImport();

    await act(async () => result.current.selectFile(qsfFile()));

    await waitFor(() => expect(result.current.aiUnavailableReason).toBe("not_enabled"));
  });

  test("keeps an in-stream error's Retry-After", async () => {
    streamWith([
      { type: "start", requestId: "r1" },
      { type: "error", code: "ai_quota_exceeded", detail: "quota", retryAfter: 30 },
    ] as TSurveyImportStreamEvent[]);
    const { result } = renderImport();

    await act(async () => result.current.selectFile(qsfFile()));

    await waitFor(() => expect(result.current.errorCode).toBe("ai_quota_exceeded"));
    expect(result.current.retryAfterSeconds).toBe(30);
  });
});

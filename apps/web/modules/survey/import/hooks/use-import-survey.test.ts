/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TSurveyImportStreamEvent } from "@/app/api/internal/surveys/import/lib/events";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import type { TSurveyImportDraft } from "@/modules/survey/import/core/draft";
import {
  SurveyImportRequestError,
  streamSurveyImportFile,
} from "@/modules/survey/import/lib/import-stream-client";
import {
  getStoredSkippedQuestions,
  readSkippedQuestionsSnapshot,
} from "@/modules/survey/import/lib/skipped-questions-store";
import {
  createSurveyFromImport,
  updateSurveyFromImport,
} from "@/modules/survey/import/lib/survey-imports-client";
import type { TSurveyImportMatch } from "@/modules/survey/import/types";
import { createV3Survey } from "@/modules/survey/list/lib/v3-surveys-client";
import { useImportSurvey } from "./use-import-survey";

const excelCheck = vi.hoisted(() => ({ getExcelExportFileKind: vi.fn() }));
// The check's own reading of a workbook is tested next to it; here only what the hook does with its answer.
vi.mock("@/modules/survey/import/lib/excel-export-file", () => excelCheck);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/modules/survey/import/lib/import-stream-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/import/lib/import-stream-client")>()),
  streamSurveyImportFile: vi.fn(),
}));

vi.mock("@/modules/survey/list/lib/v3-surveys-client", () => ({
  createV3Survey: vi.fn(() => Promise.resolve({ id: "survey1" })),
}));

vi.mock("@/modules/survey/import/lib/survey-imports-client", () => ({
  createSurveyFromImport: vi.fn(() => Promise.resolve({ id: "survey2" })),
  updateSurveyFromImport: vi.fn(() =>
    Promise.resolve({ id: "matched1", updatedAt: "2026-10-30T12:00:00.000Z" })
  ),
}));

const report = {
  source: { kind: "qsf" as const, fileName: "survey.qsf" },
  summary: {
    blocks: 1,
    questions: 1,
    languages: ["en-US"],
    logicRules: 0,
    importedLogicRules: 0,
    hiddenFields: 0,
  },
  issues: [],
};

/** A partial draft: the hook only reads its blocks, and the create is mocked. */
const payload = {
  workspaceId: "w1",
  name: "Survey (imported)",
  blocks: [
    { name: "Block 1", elements: [{ id: "q1", type: "openText", headline: { "en-US": "<p>Hi</p>" } }] },
  ],
} as unknown as TSurveyImportDraft;

const qsfFile = (
  content = '{"SurveyEntry":{"SurveyName":"Survey"},"SurveyElements":[]}',
  name = "survey.qsf"
) => new File([content], name);

/** Scripts the import stream: events go to `onEvent` in order; a thrown error is a pre-stream refusal. */
const streamWith = (events: TSurveyImportStreamEvent[], refusal?: Error) => {
  vi.mocked(streamSurveyImportFile).mockImplementation((_body, { onEvent }) => {
    if (refusal) return Promise.reject(refusal);
    events.forEach(onEvent);
    return Promise.resolve();
  });
};

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QueryClientProvider, { client: new QueryClient() }, children);

const renderImport = ({
  isAIAvailable = true,
  onSuccess = vi.fn(),
}: { isAIAvailable?: boolean; onSuccess?: (surveyId: string) => void } = {}) =>
  renderHook(() => useImportSurvey({ workspaceId: "w1", isAIAvailable, onSuccess }), {
    wrapper,
  });

const formbricksFile = (name = "Onboarding NPS.formbricks.json") => new File(['{"formbricks":{}}'], name);

const references = {
  actionClasses: [],
  attributeKeys: [{ key: "plan", name: "Plan", description: null, dataType: "string" as const }],
  embeddedFields: [],
};

beforeEach(() => {
  vi.mocked(streamSurveyImportFile).mockReset();
  excelCheck.getExcelExportFileKind.mockReset();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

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

    const [[firstBody, firstKey], [, secondKey]] = vi.mocked(createSurveyFromImport).mock.calls;
    const { workspaceId: _workspaceId, ...survey } = payload;
    expect(firstBody).toEqual({ workspaceId: "w1", survey, references });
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

describe("useImportSurvey on a Match", () => {
  const match: TSurveyImportMatch = {
    surveyId: "matched1",
    name: "Onboarding",
    status: "paused",
    updatedAt: "2026-10-30T11:00:00.000Z",
    exportedUpdatedAt: "2026-10-29T09:00:00.000Z",
    triggers: "differ",
    issues: [
      { code: "question_removed", severity: "warning", questionTag: "q2", params: { headline: "Why?" } },
    ],
    updateRefusal: [],
  };
  const { workspaceId: _workspaceId, ...survey } = payload;
  const conflict = () => new V3ApiError({ status: 409, detail: "changed", code: "conflict" });

  /** Review a Formbricks file whose survey is a Match. */
  const reviewMatch = async (offered: TSurveyImportMatch = match, onSuccess = vi.fn()) => {
    streamWith([{ type: "done", payload, report, references, match: offered }] as TSurveyImportStreamEvent[]);
    const rendered = renderImport({ onSuccess });
    await act(async () => rendered.result.current.selectFile(formbricksFile()));
    await waitFor(() => expect(rendered.result.current.status).toBe("review"));
    return rendered;
  };

  beforeEach(() => {
    vi.mocked(updateSurveyFromImport).mockReset();
    vi.mocked(updateSurveyFromImport).mockResolvedValue({ id: "matched1", updatedAt: match.updatedAt });
    vi.mocked(createSurveyFromImport).mockClear();
  });

  test("offers Update first, and updates the survey against the file's export time with the triggers chosen", async () => {
    const onSuccess = vi.fn();
    const { result } = await reviewMatch(match, onSuccess);

    expect(result.current.match).toEqual(match);
    expect(result.current.choice).toBe("update");
    expect(result.current.conflict).toBeNull();
    act(() => result.current.selectTriggersChoice("keep"));
    act(() => result.current.handleOpenInEditor());

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith("matched1"));
    expect(updateSurveyFromImport).toHaveBeenCalledWith("matched1", {
      survey,
      references,
      updatedAt: match.exportedUpdatedAt,
      triggers: "keep",
    });
    expect(createSurveyFromImport).not.toHaveBeenCalled();
  });

  test("keeps the survey's triggers when the file's are locked out", async () => {
    const { result } = await reviewMatch({ ...match, triggers: "keep_only" });

    expect(result.current.triggersChoice).toBe("keep");
    act(() => result.current.handleOpenInEditor());

    await waitFor(() => expect(updateSurveyFromImport).toHaveBeenCalled());
    expect(vi.mocked(updateSurveyFromImport).mock.calls[0][1].triggers).toBe("keep");
  });

  test("on a stale file moves to Create new without an error, and 'Update anyway' sends the review's time", async () => {
    vi.mocked(updateSurveyFromImport).mockRejectedValueOnce(conflict());
    const { result } = await reviewMatch();

    act(() => result.current.handleOpenInEditor());
    await waitFor(() => expect(result.current.conflict).toBe("stale"));
    await waitFor(() => expect(result.current.status).toBe("review"));
    expect(result.current.choice).toBe("create");
    expect(result.current.errorCode).toBeNull();

    act(() => result.current.selectChoice("update"));
    act(() => result.current.handleOpenInEditor());

    await waitFor(() => expect(updateSurveyFromImport).toHaveBeenCalledTimes(2));
    expect(vi.mocked(updateSurveyFromImport).mock.calls[1][1].updatedAt).toBe(match.updatedAt);
  });

  test("stays on 'Update anyway' when that attempt fails for another reason", async () => {
    vi.mocked(updateSurveyFromImport)
      .mockRejectedValueOnce(conflict())
      .mockRejectedValueOnce(new V3ApiError({ status: 503, detail: "busy", code: "service_unavailable" }));
    const { result } = await reviewMatch();

    act(() => result.current.handleOpenInEditor());
    await waitFor(() => expect(result.current.conflict).toBe("stale"));
    act(() => result.current.selectChoice("update"));
    act(() => result.current.handleOpenInEditor());
    await waitFor(() => expect(result.current.errorCode).toBe("service_unavailable"));

    expect(result.current.conflict).toBe("stale");
    act(() => result.current.handleOpenInEditor());
    await waitFor(() => expect(updateSurveyFromImport).toHaveBeenCalledTimes(3));
    expect(vi.mocked(updateSurveyFromImport).mock.calls[2][1].updatedAt).toBe(match.updatedAt);
  });

  test("says so when the survey changed again after the review", async () => {
    vi.mocked(updateSurveyFromImport).mockRejectedValueOnce(conflict()).mockRejectedValueOnce(conflict());
    const { result } = await reviewMatch();

    act(() => result.current.handleOpenInEditor());
    await waitFor(() => expect(result.current.conflict).toBe("stale"));
    act(() => result.current.selectChoice("update"));
    act(() => result.current.handleOpenInEditor());

    await waitFor(() => expect(result.current.errorCode).toBe("survey_changed_again"));
    expect(result.current.choice).toBe("create");
  });

  test("Create new saves the file as a new survey, never touching the matched one", async () => {
    const { result } = await reviewMatch();

    act(() => result.current.selectChoice("create"));
    act(() => result.current.handleOpenInEditor());

    await waitFor(() => expect(createSurveyFromImport).toHaveBeenCalledTimes(1));
    expect(updateSurveyFromImport).not.toHaveBeenCalled();
  });

  test("locks an active survey's Match on Create new, and one that went live since the review", async () => {
    const active = await reviewMatch({ ...match, status: "inProgress" });
    expect(active.result.current.choice).toBe("create");
    expect(active.result.current.conflict).toBe("active");

    vi.mocked(updateSurveyFromImport).mockRejectedValueOnce(
      new V3ApiError({ status: 422, detail: "active", code: "survey_active" })
    );
    const { result } = await reviewMatch();
    act(() => result.current.handleOpenInEditor());

    await waitFor(() => expect(result.current.errorCode).toBe("survey_active"));
    expect(result.current.conflict).toBe("active");
    expect(result.current.choice).toBe("create");
  });

  test("locks a Match the Update would refuse on Create new, saying why, and never tries the Update", async () => {
    const updateRefusal = [
      {
        name: "survey.blocks.0.elements.0.id",
        reason: "Element id 'q1' cannot be changed because the survey and element are no longer drafts",
        code: "immutable_identifier" as const,
      },
    ];
    const { result } = await reviewMatch({ ...match, updateRefusal });

    expect(result.current.choice).toBe("create");
    expect(result.current.conflict).toBe("refused");
    expect(result.current.match?.updateRefusal).toEqual(updateRefusal);
    // The reviewed draft the Update would send, whose paths the refusal names.
    expect(result.current.refusalSurvey).toEqual(payload);

    act(() => result.current.handleOpenInEditor());

    await waitFor(() => expect(createSurveyFromImport).toHaveBeenCalledTimes(1));
    expect(updateSurveyFromImport).not.toHaveBeenCalled();
  });

  test("forgets the Match with the review", async () => {
    const { result } = await reviewMatch();

    act(() => result.current.pickAnotherFile());

    expect(result.current.match).toBeNull();
    expect(result.current.choice).toBe("create");
  });
});

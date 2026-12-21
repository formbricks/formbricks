import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { beforeEach, vi } from "vitest";
import type { TSurveyImportStreamEvent } from "@/app/api/internal/surveys/import/lib/events";
import type { TSurveyImportDraft } from "@/modules/survey/import/core/draft";
import { streamSurveyImportFile } from "@/modules/survey/import/lib/import-stream-client";
import { useImportSurvey } from "../use-import-survey";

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

export { excelCheck, report, payload, qsfFile, streamWith, renderImport, formbricksFile, references };

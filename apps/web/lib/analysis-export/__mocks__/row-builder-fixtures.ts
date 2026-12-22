import { type TAnalysisResponse, type TAnalysisSurvey, createAnalysisRowBuilder } from "../row-builder";
import type { TAnalysisResponseFields } from "../types";

export const i18n = (en: string, ar?: string) => (ar === undefined ? { default: en } : { default: en, ar });

const languages = [
  { default: true, enabled: true, language: { id: "l1", code: "en" } },
  { default: false, enabled: true, language: { id: "l2", code: "ar" } },
] as unknown as TAnalysisSurvey["languages"];

export const choice = (id: string, code: string, en: string, ar?: string) => ({
  id,
  code,
  label: i18n(en, ar),
});

export const element = (partial: Record<string, unknown>) => ({
  required: false,
  headline: i18n(String(partial.id)),
  ...partial,
});

export const surveyWith = (
  elements: Record<string, unknown>[],
  extra: Partial<TAnalysisSurvey> = {}
): TAnalysisSurvey =>
  ({
    blocks: [{ id: "b1", name: "b", elements }],
    languages,
    embeddedFields: [],
    isVerifyEmailEnabled: false,
    isCaptureIpEnabled: false,
    ...extra,
  }) as unknown as TAnalysisSurvey;

export const response = (
  data: TAnalysisResponse["data"],
  extra: Partial<TAnalysisResponse> = {}
): TAnalysisResponse => ({
  id: "r1",
  createdAt: new Date("2026-01-02T03:04:05Z"),
  finished: true,
  language: "en",
  outcome: null,
  data,
  ...extra,
});

export const colors = element({
  id: "e1",
  code: "q1",
  type: "multipleChoiceSingle",
  headline: i18n("Colour?", "اللون؟"),
  choices: [
    choice("c1", "1", "Red", "أحمر"),
    choice("c2", "2", "Blue", "أزرق"),
    choice("c3", "3", "Green", "أخضر"),
  ],
});

export const colorsWithOther = element({
  ...colors,
  choices: [...(colors as unknown as { choices: unknown[] }).choices, choice("other", "98", "Other", "آخر")],
});

export const run = (
  elements: Record<string, unknown>[],
  responses: TAnalysisResponse[],
  options: {
    fields?: TAnalysisResponseFields;
    answers?: "codes" | "text" | "both";
    multiSelect?: "columns" | "cell";
    survey?: Partial<TAnalysisSurvey>;
  } = {}
) => {
  const builder = createAnalysisRowBuilder({
    survey: surveyWith(elements, options.survey),
    answers: options.answers ?? "codes",
    multiSelect: options.multiSelect,
    fields: options.fields ?? {},
  });
  const reports: unknown[] = [];
  const rows = responses.map((r) => builder.buildRow(r, (report) => reports.push(report)));
  const names = builder.columns.map((c) => c.name);
  const cells = (index = 0) =>
    Object.fromEntries(names.map((name, i) => [name, rows[index].codes?.[i] ?? null]));
  return { builder, rows, reports, names, cells };
};

import { createId } from "@paralleldrive/cuid2";
import type { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { getElementDefaults, universalElementPresets } from "@/modules/survey/lib/element-presets";
import { type TExcelExportApplied, applyExcelExport } from "../apply";
import { createExcelExportLabels } from "../labels";
import { writeExcelExport } from "../write";
import { editExcelExport } from "./edit-sheet";
import { readExportBytes } from "./read-export";
import { createIcuTranslate } from "./translate";

/** Shared by the `applyExcelExport` test files: an export of `EVERY_TEXT_SURVEY`, edited and imported. */

export const t = createIcuTranslate("en-US");
export const germanT = createIcuTranslate("de-DE");
export const SURVEY = EVERY_TEXT_SURVEY;

// The texts sheet's columns: hidden key, Question ID, Type, English (default), German, Logic.
export const EN = 3;
export const DE = 4;

export const exported = (survey: TSurvey = SURVEY, exportT = t, locale = "en-US") =>
  writeExcelExport({ survey, t: exportT, locale });

/** Import `bytes`, edited by `edit`, into `survey`, as the Excel export lane does. */
export const importSheet = (
  edit: (rows: string[][]) => string[][],
  { survey = SURVEY, bytes = exported(survey) }: { survey?: TSurvey; bytes?: Uint8Array } = {}
): Promise<TExcelExportApplied> =>
  applyExcelExport(survey, {
    read: readExportBytes(editExcelExport(bytes, edit)),
    labels: createExcelExportLabels([germanT, t]),
    newElement: (type: TSurveyElementTypeEnum) =>
      ({
        ...universalElementPresets,
        ...getElementDefaults(type, undefined, t),
        id: createId(),
        type,
      }) as TSurveyElement,
    t,
    truncatedSuffix: t("workspace.surveys.export.excel.truncated"),
  });

export const elementsOf = (survey: TSurvey) => survey.blocks.flatMap((block) => block.elements);
export const elementOf = (survey: TSurvey, id: string) => {
  const element = elementsOf(survey).find((candidate) => candidate.id === id);
  if (!element) throw new Error(`No element ${id}`);
  return element as TSurveyElement & Record<string, unknown>;
};
export const questionByCode = (survey: TSurvey, code: string) =>
  elementsOf(survey).find((element) => "code" in element && element.code === code);

export const codes = (applied: TExcelExportApplied) => applied.issues.map((issue) => issue.code);

/** A row added in the sheet: no key, a Question ID, a Type, and its English and German texts. */
export const added = (questionId: string, type: string, en: string, de = ""): string[] => [
  "",
  questionId,
  type,
  en,
  de,
  "",
];

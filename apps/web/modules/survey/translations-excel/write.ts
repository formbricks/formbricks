import type { TFunction } from "i18next";
import * as XLSX from "xlsx";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { toTextSheet } from "@/modules/survey/excel-export/sheet";
import { hasDefaultText, isOtherOptionPlaceholder, walkSurveyTexts } from "@/modules/survey/lib/survey-texts";
import { createCarriedOptions } from "./carried-options";
import {
  TRANSLATIONS_FORMAT,
  TRANSLATIONS_INFO_SHEET,
  TRANSLATIONS_KIND,
  TRANSLATIONS_LOCATOR_HEADER,
  TRANSLATIONS_SHEET,
  type TTranslationsLanguageHeader,
  formatLanguageHeader,
} from "./format";
import { locatorOf } from "./locator";

/**
 * The translations workbook (ENG-4009): one visible `Locator` column and one column per survey language,
 * plus a visible `Info` sheet that validates the file and tells the translator how to add a language. The
 * workbook holds no hidden state, so a user may open it in another spreadsheet tool and bring it back.
 *
 * Rich-text cells hold the stored HTML, not the flattened words: a translator's bold and links survive.
 * The default language is the first language column and is marked `— default`; its cells are the source
 * text the translator reads next to each translation.
 */

type TTranslationsColumn = TTranslationsLanguageHeader & { textKey: string };

const getLanguageColumns = (
  survey: TSurvey,
  t: TFunction,
  locale: string
): { columns: TTranslationsColumn[]; defaultCode: string } => {
  if (survey.languages.length === 0) {
    const name = t("workspace.surveys.export.excel.text_column");
    return {
      columns: [{ name, code: "default", isDefault: true, textKey: "default" }],
      defaultCode: "default",
    };
  }

  // The default language first, then the others by code: the survey stores no order for its languages,
  // and a stable order keeps the columns where they were from one download to the next.
  const languages = [...survey.languages].sort(
    (a, b) => Number(b.default) - Number(a.default) || a.language.code.localeCompare(b.language.code, "en")
  );
  const columns = languages.map(({ language, default: isDefault }) => ({
    name: getLanguageLabel(language.code, locale) ?? language.alias ?? language.code,
    code: language.code,
    isDefault,
    textKey: isDefault ? "default" : language.code,
  }));
  return {
    columns,
    defaultCode: columns.find((column) => column.isDefault)?.code ?? columns[0]?.code ?? "default",
  };
};

/**
 * The rows the file lists: the texts the Translations dialog shows, with the "Other" fallback, except options
 * carried forward from an earlier question, which are translated on that question.
 */
const getTextRows = (survey: TSurvey, t: TFunction, columns: TTranslationsColumn[]): string[][] => {
  const { isCarriedOption } = createCarriedOptions(survey);
  return walkSurveyTexts(survey).flatMap((text) => {
    if (isCarriedOption(text)) return [];
    if (isOtherOptionPlaceholder(text)) {
      const fallback = text.value?.default?.trim()
        ? text.value.default
        : t("workspace.surveys.edit.please_specify");
      const cells = columns.map(({ textKey }) =>
        textKey === "default" ? fallback : (text.value?.[textKey] ?? "")
      );
      return [[locatorOf(text), ...cells]];
    }
    if (!text.value || !hasDefaultText(text)) return [];
    return [
      [
        locatorOf(text),
        ...columns.map(
          ({ textKey }) => (textKey === "default" ? text.value?.default : text.value?.[textKey]) ?? ""
        ),
      ],
    ];
  });
};

const getInfoRows = ({
  survey,
  columns,
  defaultCode,
  locale,
  t,
  exportedAt,
}: {
  survey: TSurvey;
  columns: TTranslationsColumn[];
  defaultCode: string;
  locale: string;
  t: TFunction;
  exportedAt: Date;
}): string[][] => [
  ["format", String(TRANSLATIONS_FORMAT)],
  ["kind", TRANSLATIONS_KIND],
  ["surveyId", survey.id],
  ["default", defaultCode],
  ["languages", ...columns.map(({ code }) => code)],
  ["downloadedAt", exportedAt.toISOString()],
  ["locale", locale],
  [],
  [t("workspace.surveys.translations.file.how_to_use")],
  [t("workspace.surveys.translations.file.locator_hint")],
  [t("workspace.surveys.translations.file.language_hint")],
  [t("workspace.surveys.translations.file.source_hint")],
];

/**
 * The survey as a translations workbook. `t` and `locale` name the language columns and write the Info
 * sheet's instructions in the exporting user's language; the texts are the survey's own, per language.
 */
export const writeTranslationsWorkbook = ({
  survey,
  t,
  locale,
  exportedAt = new Date(),
}: {
  survey: TSurvey;
  t: TFunction;
  locale: string;
  exportedAt?: Date;
}): Uint8Array<ArrayBuffer> => {
  const truncatedSuffix = t("workspace.surveys.export.excel.truncated");
  const { columns, defaultCode } = getLanguageColumns(survey, t, locale);
  const header = [TRANSLATIONS_LOCATOR_HEADER, ...columns.map(formatLanguageHeader)];
  const rows = getTextRows(survey, t, columns);

  const translations = toTextSheet([header, ...rows], truncatedSuffix);
  translations["!cols"] = [{ wch: 62 }, ...columns.map(() => ({ wch: 50 }))];

  const info = toTextSheet(
    getInfoRows({ survey, columns, defaultCode, locale, t, exportedAt }),
    truncatedSuffix
  );
  info["!cols"] = [{ wch: 18 }, { wch: 80 }];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, translations, TRANSLATIONS_SHEET);
  XLSX.utils.book_append_sheet(workbook, info, TRANSLATIONS_INFO_SHEET);
  workbook.Props = { Title: survey.name };

  const data = XLSX.write(workbook, {
    type: "array",
    bookType: "xlsx",
    bookSST: true,
    compression: true,
  }) as ArrayBuffer;
  return new Uint8Array(data);
};

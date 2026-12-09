"use client";

import { useTranslation } from "react-i18next";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { isRichTextLocator } from "@/modules/survey/translations-excel/locator";
import type { TTranslationsPreviewChange } from "@/modules/survey/translations-excel/preview";
import { describeSurveyText, toDisplayText } from "../lib/translations-display";

const DISPLAY_CHARS = 140;

const displayText = (value: string, locator: string, survey: TSurvey): string => {
  const text = toDisplayText(value, survey, isRichTextLocator(locator));
  return text.length > DISPLAY_CHARS ? `${text.slice(0, DISPLAY_CHARS - 1)}…` : text;
};

/**
 * The changes one translations preview applies, as plain text. Each row is named by its question and field,
 * as the editor shows them; rich-text cells show their words, not their markup, and recalls show as
 * `@Label`. This is a review table, and React renders every value as text, never as HTML.
 */
export const TranslationsPreviewTable = ({
  changes,
  survey,
  nameLanguage,
  testId,
  maxRows = 100,
}: Readonly<{
  changes: TTranslationsPreviewChange[];
  /** The survey the preview was built from, which names each row's question. */
  survey: TSurvey;
  nameLanguage: (code: string) => string;
  testId: string;
  maxRows?: number;
}>) => {
  const { t } = useTranslation();

  if (changes.length === 0) return null;
  const shown = changes.slice(0, maxRows);

  return (
    <div className="space-y-1">
      <div className="overflow-auto rounded-md border border-slate-200">
        <table className="w-full text-xs" data-testid={testId}>
          <thead className="bg-slate-50 text-left text-slate-600">
            <tr>
              <th className="px-2 py-1.5 font-medium">
                {t("workspace.surveys.translations.import.table.row")}
              </th>
              <th className="px-2 py-1.5 font-medium">
                {t("workspace.surveys.translations.import.table.question")}
              </th>
              <th className="px-2 py-1.5 font-medium">
                {t("workspace.surveys.translations.import.table.language")}
              </th>
              <th className="px-2 py-1.5 font-medium">
                {t("workspace.surveys.translations.import.table.current")}
              </th>
              <th className="px-2 py-1.5 font-medium">
                {t("workspace.surveys.translations.import.table.next")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            {shown.map((change) => (
              <tr
                key={`${change.row}-${change.path}-${change.textKey}`}
                data-testid="translations-preview-row">
                <td className="px-2 py-1.5 align-top text-slate-500">{change.row}</td>
                <td className="max-w-[18rem] px-2 py-1.5 align-top break-words text-slate-600">
                  {describeSurveyText(change.text, survey, t)}
                </td>
                <td className="px-2 py-1.5 align-top whitespace-nowrap">{nameLanguage(change.language)}</td>
                <td className="max-w-[16rem] px-2 py-1.5 align-top break-words text-slate-500">
                  {displayText(change.current, change.locator, survey) || "—"}
                </td>
                <td className="max-w-[16rem] px-2 py-1.5 align-top break-words">
                  {displayText(change.next, change.locator, survey) || "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {changes.length > maxRows ? (
        <p className="text-xs text-slate-500">
          {t("workspace.surveys.translations.import.table.more", {
            shown: maxRows,
            total: changes.length,
          })}
        </p>
      ) : null}
    </div>
  );
};

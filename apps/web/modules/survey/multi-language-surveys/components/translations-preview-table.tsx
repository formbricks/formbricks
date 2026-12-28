"use client";

import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { isRichTextLocator } from "@/modules/survey/translations-excel/locator";
import type { TTranslationsPreviewChange } from "@/modules/survey/translations-excel/preview";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/modules/ui/components/table";
import { describeSurveyText, toDisplayText } from "../lib/translations-display";

const DISPLAY_CHARS = 140;

const displayText = (value: string, locator: string, survey: TSurvey, t: TFunction): string => {
  const text = toDisplayText(value, survey, isRichTextLocator(locator), t);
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
      <div className="rounded-md border border-slate-200">
        <Table className="text-xs" data-testid={testId}>
          <TableHeader className="text-slate-600">
            <TableRow className="bg-slate-50">
              <TableHead className="h-auto px-2 py-1.5 font-medium">
                {t("workspace.surveys.translations.import.table.row")}
              </TableHead>
              <TableHead className="h-auto px-2 py-1.5 font-medium">
                {t("workspace.surveys.translations.import.table.question")}
              </TableHead>
              <TableHead className="h-auto px-2 py-1.5 font-medium">
                {t("workspace.surveys.translations.import.table.language")}
              </TableHead>
              <TableHead className="h-auto px-2 py-1.5 font-medium">
                {t("workspace.surveys.translations.import.table.current")}
              </TableHead>
              <TableHead className="h-auto px-2 py-1.5 font-medium">
                {t("workspace.surveys.translations.import.table.next")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="text-slate-700">
            {shown.map((change) => (
              <TableRow
                key={`${change.row}-${change.path}-${change.textKey}`}
                data-testid="translations-preview-row">
                <TableCell className="px-2 py-1.5 align-top text-slate-500">{change.row}</TableCell>
                <TableCell className="max-w-[18rem] px-2 py-1.5 align-top break-words text-slate-600">
                  {describeSurveyText(change.text, survey, t)}
                </TableCell>
                <TableCell className="px-2 py-1.5 align-top whitespace-nowrap">
                  {nameLanguage(change.language)}
                </TableCell>
                <TableCell className="max-w-[16rem] px-2 py-1.5 align-top break-words text-slate-500">
                  {displayText(change.current, change.locator, survey, t) || "—"}
                </TableCell>
                <TableCell className="max-w-[16rem] px-2 py-1.5 align-top break-words">
                  {displayText(change.next, change.locator, survey, t) || "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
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

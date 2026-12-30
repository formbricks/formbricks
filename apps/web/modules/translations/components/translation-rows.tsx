"use client";

import DOMPurify from "isomorphic-dompurify";
import { Loader2Icon } from "lucide-react";
import { memo, useId } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/modules/ui/components/badge";
import { Input } from "@/modules/ui/components/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/modules/ui/components/table";
import { type TTranslationRowProps, isSameTranslationRow } from "../lib/translation-row-props";
import {
  type TTranslationField,
  type TTranslationLanguage,
  type TTranslationText,
  groupTexts,
  isTranslationMissing,
} from "../lib/translation-texts";
import { RichTextTranslationInput, type TRichTextOptions } from "./rich-text-translation-input";

export interface TranslationRowsProps {
  readonly texts: readonly TTranslationText[];
  readonly defaultLanguageName: string;
  readonly language: TTranslationLanguage;
  /** Applies to the texts as they are when it is called: a row may hold on to an earlier one. */
  readonly onChange: (key: string, value: string) => void;
  readonly getField?: (text: TTranslationText) => TTranslationField;
  readonly getRichTextOptions: (text: TTranslationText) => TRichTextOptions;
  /** The texts being translated right now: typing there would race the answer. */
  readonly busyKeys?: ReadonlySet<string>;
}

const OriginalText = ({ text }: { readonly text: TTranslationText }) => {
  const { t } = useTranslation();

  if (!text.original) {
    return <span className="text-slate-400 italic">{t("common.no_text_found")}</span>;
  }
  if (!text.isRichText) return <span className="wrap-anywhere whitespace-pre-wrap">{text.original}</span>;
  // Sanitized with DOMPurify. Links lose their address: following one would leave the editor.
  // nosemgrep: javascript.react.dangerouslysetinnerhtml
  return (
    <div
      className="wrap-anywhere [&_a]:underline"
      dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(text.original, { FORBID_ATTR: ["href"] }) }}
    />
  );
};

interface TranslationRowProps extends TTranslationRowProps {
  readonly onChange: TranslationRowsProps["onChange"];
  readonly getRichTextOptions: TranslationRowsProps["getRichTextOptions"];
}

const TranslationRowComponent = ({
  text,
  language,
  onChange,
  field,
  getRichTextOptions,
  isBusy,
}: TranslationRowProps) => {
  const { t } = useTranslation();
  const id = useId();
  const labelId = `${id}-label`;
  const belowId = `${id}-below`;
  const value = text.translations[language.code] ?? "";
  const isDisabled = isBusy || !!field.isLocked;

  return (
    <TableRow data-testid={`translation-row-${text.key}`}>
      <TableCell className="space-y-1 px-3 py-2.5 align-top text-xs font-medium text-slate-500">
        <span id={labelId} className="block">
          {text.label}
        </span>
        {field.isRequired && isTranslationMissing(text, language.code) && (
          <Badge type="warning" size="tiny" text={t("common.required")} />
        )}
      </TableCell>
      <TableCell className="px-3 py-2.5 align-top text-slate-700" dir="auto">
        <OriginalText text={text} />
      </TableCell>
      <TableCell className="px-3 py-2.5 align-top">
        <div className="flex items-start gap-1">
          <div className="relative min-w-0 flex-1 space-y-1.5" aria-busy={isBusy}>
            {isBusy && (
              <Loader2Icon
                className="absolute top-2.5 right-3 z-10 size-4 animate-spin text-slate-500"
                aria-hidden="true"
              />
            )}
            {text.isRichText ? (
              // Keyed by language: the editor reads its text once, on mount.
              <RichTextTranslationInput
                key={language.code}
                value={value}
                onChange={(next) => onChange(text.key, next)}
                labelledBy={labelId}
                isDisabled={isDisabled}
                options={getRichTextOptions(text)}
              />
            ) : (
              <Input
                dir="auto"
                value={value}
                onChange={(event) => onChange(text.key, event.target.value)}
                maxLength={field.maxLength}
                disabled={isDisabled}
                aria-labelledby={labelId}
                aria-required={field.isRequired}
                aria-describedby={field.below ? belowId : undefined}
              />
            )}
            {field.below && <div id={belowId}>{field.below}</div>}
          </div>
          {field.aside}
        </div>
      </TableCell>
    </TableRow>
  );
};

/**
 * Typing changes one text, but hands every row new props. A long survey has a rich-text editor in dozens of
 * rows, so only the rows that show something else render again.
 */
const TranslationRow = memo(TranslationRowComponent, isSameTranslationRow);

/** Every text with the default language's wording beside its field in `language`, under what it belongs to. */
export const TranslationRows = ({
  texts,
  defaultLanguageName,
  language,
  onChange,
  getField,
  getRichTextOptions,
  busyKeys,
}: TranslationRowsProps) => {
  const { t } = useTranslation();
  const headClass = "h-9 px-3 text-xs font-medium text-slate-500";

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200">
      <Table className="table-fixed">
        <TableHeader>
          <TableRow className="bg-slate-50">
            <TableHead className={`${headClass} w-32`} aria-label={t("workspace.translations.text")} />
            <TableHead className={headClass}>{defaultLanguageName}</TableHead>
            <TableHead className={`${headClass} w-1/2`}>{language.name}</TableHead>
          </TableRow>
        </TableHeader>
        {groupTexts(texts).map(({ group, texts: groupedTexts }) => (
          <TableBody key={group?.id ?? groupedTexts[0].key} className="border-b last:border-b-0">
            {group && (
              <TableRow className="bg-slate-50">
                <TableHead colSpan={3} scope="rowgroup" className="h-auto px-3 py-2">
                  <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-slate-800">
                    {group.displayId && (
                      <span className="shrink-0 rounded-sm bg-slate-200 px-1.5 py-0.5 text-xs text-slate-600">
                        {group.displayId}
                      </span>
                    )}
                    <span className="truncate">{group.label}</span>
                  </span>
                </TableHead>
              </TableRow>
            )}
            {groupedTexts.map((text) => (
              <TranslationRow
                key={text.key}
                text={text}
                language={language}
                onChange={onChange}
                field={getField?.(text) ?? {}}
                getRichTextOptions={getRichTextOptions}
                isBusy={busyKeys?.has(text.key) ?? false}
              />
            ))}
          </TableBody>
        ))}
      </Table>
    </div>
  );
};

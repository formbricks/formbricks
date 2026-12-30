"use client";

import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Checkbox } from "@/modules/ui/components/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import type { TAITranslationRun } from "../hooks/use-ai-translation-run";
import { type TTranslationLanguage, type TTranslationText, getMissingTexts } from "../lib/translation-texts";
import { AITranslateButton, type TAIAvailability } from "./ai-translate-button";
import { focusLanguageMenu } from "./languages-table";
import type { TRichTextOptions } from "./rich-text-translation-input";
import { TranslationRows, type TranslationRowsProps } from "./translation-rows";

interface TranslationsDialogProps {
  /** The language to open on. The dialog is mounted while it is open, so its filter starts off each time. */
  readonly initialCode: string;
  /** Whether it opens on the missing texts only, e.g. from an error about them. */
  readonly initialMissingOnly?: boolean;
  readonly onClose: () => void;
  readonly defaultLanguageName: string;
  readonly languages: readonly TTranslationLanguage[];
  readonly texts: readonly TTranslationText[];
  readonly onChange: (code: string, key: string, value: string) => void;
  readonly getField?: (
    text: TTranslationText,
    code: string
  ) => ReturnType<NonNullable<TranslationRowsProps["getField"]>>;
  readonly getRichTextOptions: (text: TTranslationText, code: string) => TRichTextOptions;
  readonly availability: TAIAvailability;
  readonly run: TAITranslationRun;
  /** Shown instead of the rows when there is nothing to translate at all. */
  readonly emptyMessage?: string;
  /** As tall as its texts, for an owner with few of them. Otherwise it keeps one height while filtering. */
  readonly fitsContent?: boolean;
}

const getKeys = (texts: readonly TTranslationText[]): ReadonlySet<string> =>
  new Set(texts.map(({ key }) => key));

/**
 * Every text of a survey or a creative in one language at a time. Each change goes straight into the
 * owner's draft, so switching the language or closing the dialog, however it is closed, keeps it. A run
 * goes on after closing: the languages table shows it and can stop it.
 */
export const TranslationsDialog = ({
  initialCode,
  initialMissingOnly = false,
  onClose,
  defaultLanguageName,
  languages,
  texts,
  onChange,
  getField,
  getRichTextOptions,
  availability,
  run,
  emptyMessage,
  fitsContent = false,
}: TranslationsDialogProps) => {
  const { t } = useTranslation();
  const missingOnlyId = useId();
  const [code, setCode] = useState(initialCode);
  // "Missing only" lists what was missing when it was ticked, or when the language changed: a row must
  // not vanish under the cursor once its first letter is typed.
  const [missingOnlyKeys, setMissingOnlyKeys] = useState<ReadonlySet<string> | null>(() =>
    initialMissingOnly ? getKeys(getMissingTexts(texts, initialCode)) : null
  );

  const language = languages.find((candidate) => candidate.code === code) ?? languages[0];
  if (!language) return null;

  const missingTexts = getMissingTexts(texts, language.code);
  const shownTexts = missingOnlyKeys ? texts.filter(({ key }) => missingOnlyKeys.has(key)) : texts;

  const changeLanguage = (nextCode: string) => {
    setCode(nextCode);
    if (missingOnlyKeys) setMissingOnlyKeys(getKeys(getMissingTexts(texts, nextCode)));
  };

  const renderBody = () => {
    if (texts.length === 0) return <p className="text-slate-500">{emptyMessage}</p>;
    if (shownTexts.length === 0) {
      return (
        <p className="py-10 text-center text-slate-500">
          {t("workspace.translations.every_text_translated", { language: language.name })}
        </p>
      );
    }
    return (
      <TranslationRows
        texts={shownTexts}
        defaultLanguageName={defaultLanguageName}
        language={language}
        onChange={(key, value) => onChange(language.code, key, value)}
        getField={getField ? (text) => getField(text, language.code) : undefined}
        getRichTextOptions={(text) => getRichTextOptions(text, language.code)}
        busyKeys={run.runningCode === language.code ? run.runningKeys : undefined}
      />
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        width="wide"
        className={fitsContent ? "min-h-80" : "h-[90dvh]"}
        disableCloseOnOutsideClick
        closeOnEscape
        onCloseAutoFocus={(event) => {
          // It opens without a DialogTrigger, so Radix has nothing to return the focus to.
          event.preventDefault();
          focusLanguageMenu(initialCode);
        }}
        aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t("workspace.translations.title")}</DialogTitle>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            {/* Off during a run, which translates the language it started with. */}
            <Select value={language.code} onValueChange={changeLanguage} disabled={run.isRunning}>
              <SelectTrigger className="w-48 bg-white" aria-label={t("common.language")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {languages.map((option) => (
                  <SelectItem key={option.code} value={option.code}>
                    {option.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex items-center gap-2">
              <Checkbox
                id={missingOnlyId}
                checked={missingOnlyKeys !== null}
                onCheckedChange={(checked) =>
                  setMissingOnlyKeys(checked === true ? getKeys(missingTexts) : null)
                }
              />
              <Label htmlFor={missingOnlyId} className="font-normal">
                {t("workspace.translations.missing_only", { count: missingTexts.length })}
              </Label>
            </div>
            <div className="ml-auto">
              <AITranslateButton
                label={t("workspace.translations.translate_missing", { count: missingTexts.length })}
                onClick={() => void run.translateOne(language)}
                onStop={run.stop}
                availability={availability}
                hasMissing={missingTexts.length > 0}
                isRunning={run.isRunning}
              />
            </div>
          </div>
        </DialogHeader>

        <DialogBody>{renderBody()}</DialogBody>

        <DialogFooter>
          <Button onClick={onClose}>{t("common.done")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

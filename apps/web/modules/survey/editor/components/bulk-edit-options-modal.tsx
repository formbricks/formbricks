"use client";

import { createId } from "@paralleldrive/cuid2";
import { type JSX, useState } from "react";
import { useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { TI18nString } from "@formbricks/types/i18n";
import { TSurveyMultipleChoiceElement } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import {
  SURVEY_SAVE_ARRAY_BUDGET,
  SURVEY_SAVE_MAX_BODY_BYTES,
  SURVEY_SAVE_MAX_STRING_LENGTH,
} from "@/app/api/internal/surveys/[surveyId]/lib/limits";
import { createI18nString } from "@/lib/i18n/utils";
import { findElementLocation } from "@/modules/survey/editor/lib/blocks";
import {
  applyChoiceTranslations,
  getBulkEditSizeError,
  getEditableChoices,
  haveChoicesChanged,
} from "@/modules/survey/editor/lib/bulk-choice-translations";
import type { TElementLock } from "@/modules/survey/editor/lib/published-lock";
import { ensureSpecialChoicesOrder, isSpecialChoiceId } from "@/modules/survey/editor/lib/special-choices";
import { findOptionUse } from "@/modules/survey/editor/lib/utils";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import {
  FormControl,
  FormDescription,
  FormError,
  FormField,
  FormItem,
  FormLabel,
  FormProvider,
} from "@/modules/ui/components/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { Textarea } from "@/modules/ui/components/textarea";

interface BulkEditOptionsModalProps {
  readonly lock: TElementLock;
  readonly carriedIds: ReadonlySet<string>;
  readonly onClose: () => void;
  readonly onSave: (updatedChoices: TSurveyMultipleChoiceElement["choices"]) => void;
  readonly element: TSurveyMultipleChoiceElement;
  readonly localSurvey: TSurvey;
  readonly surveyLanguageCodes: string[];
  readonly locale: TUserLocale;
}

const parseUniqueLines = (content: string): string[] => {
  return [
    ...new Set(
      content
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    ),
  ];
};

const updateChoiceLabel = (
  choice: TSurveyMultipleChoiceElement["choices"][number],
  newLabel: string,
  selectedLangCode: string,
  allLangCodes: string[]
): TSurveyMultipleChoiceElement["choices"][number] => {
  const label = Object.fromEntries([
    ...allLangCodes.map((code) => [code, choice.label[code] ?? ""]),
    [selectedLangCode, newLabel],
  ]) as TI18nString;

  return { ...choice, label };
};

export const BulkEditOptionsModal = ({
  lock,
  onClose,
  carriedIds,
  onSave,
  element,
  localSurvey,
  surveyLanguageCodes,
  locale,
}: BulkEditOptionsModalProps): JSX.Element => {
  const { t } = useTranslation();
  // Keep the opening order for the whole edit, even if the survey refreshes underneath the dialog.
  const [original] = useState(() => getEditableChoices(element.choices, carriedIds));
  const [selectedLanguageCode, setSelectedLanguageCode] = useState("default");
  const optionLines = (code: string) => original.map((choice) => choice.label[code] ?? "").join("\n");
  const form = useForm({ defaultValues: { options: optionLines("default") } });
  const [validationError, setValidationError] = useState<string | null>(null);
  const isTranslation = selectedLanguageCode !== "default";
  const canTranslate =
    !lock.isActive &&
    localSurvey.status === "draft" &&
    localSurvey.languages.length > 1 &&
    original.length > 0;
  const languageName = (code: string) => getLanguageLabel(code, locale) ?? code;
  const selectedCode = isTranslation
    ? selectedLanguageCode
    : localSurvey.languages.find((lang) => lang.default)?.language.code;
  const title =
    localSurvey.languages.length > 1 && selectedCode
      ? t("workspace.surveys.edit.bulk_edit_options_for", { language: languageName(selectedCode) })
      : t("workspace.surveys.edit.bulk_edit_options");
  const description = isTranslation
    ? t("workspace.surveys.edit.bulk_translate_description", { total: original.length })
    : t("workspace.surveys.edit.bulk_edit_description");

  const validateRemovedOptions = (
    newLabels: string[],
    regularChoices: TSurveyMultipleChoiceElement["choices"]
  ): string | null => {
    const originalLabels = regularChoices.map((c) => c.label[selectedLanguageCode] || "");
    const missingLabels = originalLabels.filter((label) => label && !newLabels.includes(label));

    if (missingLabels.length === 0) return null;

    // Find which choices have missing labels and check if they're used in logic
    const choicesWithMissingLabels = missingLabels
      .map((label) => regularChoices.find((c) => c.label[selectedLanguageCode] === label))
      .filter((c): c is TSurveyMultipleChoiceElement["choices"][number] => c !== undefined);

    // Get all elements to find which block has the logic
    const allElements = getElementsFromBlocks(localSurvey.blocks);

    // Build detailed error info: option label -> block name where it's used
    const problematicOptions: { optionLabel: string; blockName: string }[] = [];
    let usedInShowIf = false;

    for (const choice of choicesWithMissingLabels) {
      const use = findOptionUse(localSurvey, element.id, choice.id);
      if (use) {
        if (use.kind === "showIf") usedInShowIf = true;
        const elementWithLogic = allElements[use.elementIndex];
        // Find which block contains this element
        const { block } = findElementLocation(localSurvey, elementWithLogic.id);
        if (block) {
          const optionLabel = choice.label[selectedLanguageCode] || "";
          problematicOptions.push({ optionLabel, blockName: block.name });
        }
      }
    }

    if (problematicOptions.length === 0) return null;

    // Format: "Option '3' is used in logic at 'Block Name'"
    const details = problematicOptions.map((opt) => `"${opt.optionLabel}" → ${opt.blockName}`).join(", ");

    return usedInShowIf
      ? t("workspace.surveys.edit.options_used_in_logic_or_show_if_bulk_error", { questionIndexes: details })
      : t("workspace.surveys.edit.options_used_in_logic_bulk_error", { questionIndexes: details });
  };

  const showOptionLimit = () =>
    setValidationError(
      t("workspace.surveys.edit.bulk_edit_limit", {
        max: SURVEY_SAVE_ARRAY_BUDGET.maxItems,
        total: SURVEY_SAVE_ARRAY_BUDGET.maxTotalElements,
      })
    );

  const save = (choices: TSurveyMultipleChoiceElement["choices"]) => {
    const error = getBulkEditSizeError(localSurvey, element.id, choices);
    if (error === "tooMany") return showOptionLimit();
    if (error === "tooLarge") {
      setValidationError(
        t("workspace.surveys.edit.bulk_translate_size", { max: SURVEY_SAVE_MAX_BODY_BYTES / (1024 * 1024) })
      );
      return;
    }
    if (error === "tooLong") {
      setValidationError(t("common.use_at_most_characters", { max: SURVEY_SAVE_MAX_STRING_LENGTH }));
      return;
    }
    if (error === "stale") {
      setValidationError(t("workspace.surveys.edit.bulk_translate_stale"));
      return;
    }
    onSave(choices);
    onClose();
    toast.success(t("workspace.surveys.edit.changes_saved"));
  };

  const handleSave = () => {
    if (lock.isTypeLocked) return;
    const textareaValue = form.getValues("options");
    if (isTranslation) {
      const result = applyChoiceTranslations({
        choices: element.choices,
        carriedIds,
        original,
        languageCode: selectedLanguageCode,
        content: textareaValue,
        lock,
      });
      if (
        !canTranslate ||
        !surveyLanguageCodes.includes(selectedLanguageCode) ||
        result === "stale" ||
        result === "locked"
      ) {
        setValidationError(t("workspace.surveys.edit.bulk_translate_stale"));
      } else if (result === "count") {
        setValidationError(t("workspace.surveys.edit.bulk_translate_count", { total: original.length }));
      } else {
        save(result);
      }
      return;
    }

    const regularChoices = getEditableChoices(element.choices, carriedIds);
    if (haveChoicesChanged(regularChoices, original, selectedLanguageCode)) {
      setValidationError(t("workspace.surveys.edit.bulk_translate_stale"));
      return;
    }
    const newLabels = parseUniqueLines(textareaValue);
    if (newLabels.length > SURVEY_SAVE_ARRAY_BUDGET.maxItems) return showOptionLimit();
    const error = validateRemovedOptions(newLabels, regularChoices);

    if (error) {
      setValidationError(error);
      return;
    }

    const updatedChoices = newLabels.map((label, idx) =>
      idx < regularChoices.length
        ? updateChoiceLabel(regularChoices[idx], label, selectedLanguageCode, surveyLanguageCodes)
        : { id: createId(), label: createI18nString(label, surveyLanguageCodes) }
    );

    save(
      ensureSpecialChoicesOrder([
        ...element.choices.filter((c) => carriedIds.has(c.id)),
        ...updatedChoices,
        ...element.choices.filter((c) => isSpecialChoiceId(c.id)),
      ])
    );
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent aria-describedby={undefined} className="max-w-2xl overflow-y-auto md:overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>

        {canTranslate && (
          <Select
            value={selectedLanguageCode}
            onValueChange={(code) => {
              setSelectedLanguageCode(code);
              form.reset({ options: optionLines(code) });
              setValidationError(null);
            }}>
            <SelectTrigger aria-label={t("common.language")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {localSurvey.languages.map(({ language, default: isDefault }) => (
                <SelectItem key={language.id} value={isDefault ? "default" : language.code}>
                  {languageName(language.code)} ({language.code})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <FormProvider {...form}>
          <FormField
            control={form.control}
            name="options"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="sr-only">{title}</FormLabel>
                <FormDescription>{description}</FormDescription>
                <FormControl>
                  <Textarea
                    {...field}
                    aria-invalid={!!validationError}
                    aria-errormessage={validationError ? "bulk-edit-error" : undefined}
                    isInvalid={!!validationError}
                    onChange={(event) => {
                      field.onChange(event);
                      setValidationError(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.shiftKey && event.key === "Enter") {
                        event.preventDefault();
                        handleSave();
                      }
                    }}
                    rows={15}
                    className="max-h-[40dvh] resize-y bg-white p-3 font-mono"
                    placeholder={description}
                  />
                </FormControl>
                <FormError id="bulk-edit-error" role="alert">
                  {validationError}
                </FormError>
              </FormItem>
            )}
          />
        </FormProvider>

        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleSave}>{t("workspace.surveys.edit.update_options")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

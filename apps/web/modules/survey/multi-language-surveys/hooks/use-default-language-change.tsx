"use client";

import type { Dispatch, ReactNode, SetStateAction } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { Language } from "@formbricks/database/prisma-browser";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { DropdownMenuItem } from "@/modules/ui/components/dropdown-menu";
import { InfoTooltipRenderer } from "@/modules/ui/components/info-tooltip";
import { hasLockedTranslations } from "../lib/published-translation-lock";
import type { TranslatableString } from "../lib/types";
import {
  computeTranslationProgress,
  makeLanguageSoleDefault,
  removeAllTranslations,
  swapDefaultLanguage,
} from "../lib/utils";

const DEFAULT_CHANGE_TOOLTIP_DELAY_MS = 500;

export interface TConfirmationModalInfo {
  title: string;
  open: boolean;
  body: string;
  /** Replaces the dialog's default "cannot be undone" line, for a change that can be. */
  description?: string;
  buttonText: string;
  buttonVariant?: "default" | "destructive";
  onConfirm: () => void;
}

interface UseDefaultLanguageChangeInput {
  localSurvey: TSurvey;
  /** The survey as stored: what the published lock compares the translations against. */
  persistedSurvey: TSurvey;
  /** How many responses the survey has: a default swap is only lossless while there are none. */
  responseCount: number;
  workspaceLanguages: Language[];
  defaultLanguage: TSurvey["languages"][number]["language"] | undefined;
  translatableStrings: TranslatableString[];
  locale: TUserLocale;
  updateLocalSurvey: (survey: TSurvey) => void;
  /** Toasts and returns true when the published lock refuses removing translations. */
  isRemovalLocked: (languageCode?: string) => boolean;
  setConfirmationModalInfo: Dispatch<SetStateAction<TConfirmationModalInfo>>;
  /** Called when changing the default drops the survey back to no languages. */
  onDeactivate: () => void;
}

/**
 * Changing a survey's default language from the editor's Language tab: swap with a translation while the survey
 * is an unanswered draft, otherwise remove every translation first, each behind its own confirmation.
 */
export const useDefaultLanguageChange = ({
  localSurvey,
  persistedSurvey,
  responseCount,
  workspaceLanguages,
  defaultLanguage,
  translatableStrings,
  locale,
  updateLocalSurvey,
  isRemovalLocked,
  setConfirmationModalInfo,
  onDeactivate,
}: UseDefaultLanguageChangeInput): {
  handleChangeDefault: () => void;
  handleMakeDefault: (code: string) => void;
  renderDefaultChangeItem: (label: string, onSelect: () => void) => ReactNode;
} => {
  const { t } = useTranslation();

  // The fallback when a swap is not possible (live survey, responses, or a language the survey does not
  // hold yet): changing the default means removing every translation first, so both entry points share
  // one confirmation that says so. From the default row the survey drops back to no languages; from
  // "Make default" on a language, that language becomes the sole default in the same step.
  const openChangeDefaultConfirmation = (onConfirm: () => void) => {
    setConfirmationModalInfo({
      open: true,
      title: t("workspace.surveys.edit.change_default"),
      body: t("workspace.surveys.edit.to_change_the_default_you_need_to_remove_all_translations_first"),
      buttonText: t("workspace.surveys.edit.remove_and_change_default"),
      buttonVariant: "destructive",
      onConfirm: () => {
        onConfirm();
        setConfirmationModalInfo((prev) => ({ ...prev, open: false }));
      },
    });
  };

  const handleChangeDefault = () => {
    if (isRemovalLocked()) return;
    openChangeDefaultConfirmation(() => {
      // Actually strip every non-default language's keys from the survey object. Using
      // updateSurveyTranslations([]) here only re-seeds keys and leaves stale empty code keys
      // behind, which can later be promoted into a broken default (ENG-2001).
      updateLocalSurvey({ ...removeAllTranslations(localSurvey), languages: [] });
      onDeactivate();
    });
  };

  // A draft nobody has answered can swap its default with a translation: no response, Hub record or
  // lock has recorded a language against the texts yet, so every text stays where a reader finds it.
  const canSwapDefault = persistedSurvey.status === "draft" && responseCount === 0;

  // Without the swap, changing the default removes every translation, which the published lock refuses on
  // save. Offering it would only end in an error, so the menu item is disabled and explains why.
  const isDefaultChangeLocked = !canSwapDefault && hasLockedTranslations(persistedSurvey);

  const renderDefaultChangeItem = (label: string, onSelect: () => void) => (
    <InfoTooltipRenderer
      shouldRender={isDefaultChangeLocked}
      delayDuration={DEFAULT_CHANGE_TOOLTIP_DELAY_MS}
      triggerClass="block"
      tooltipContent={t("workspace.surveys.edit.change_default_locked")}>
      <DropdownMenuItem disabled={isDefaultChangeLocked} onClick={onSelect}>
        {label}
      </DropdownMenuItem>
    </InfoTooltipRenderer>
  );

  const openSwapDefaultConfirmation = (code: string, oldDefaultCode: string, swapped: TSurvey) => {
    setConfirmationModalInfo({
      open: true,
      title: t("workspace.surveys.edit.change_default"),
      body: t("workspace.surveys.edit.change_default_swap_body", {
        newDefault: getLanguageLabel(code, locale) ?? code,
        oldDefault: getLanguageLabel(oldDefaultCode, locale) ?? oldDefaultCode,
      }),
      description: t("workspace.surveys.edit.change_default_swap_description"),
      buttonText: t("workspace.surveys.edit.change_default"),
      buttonVariant: "default",
      onConfirm: () => {
        setConfirmationModalInfo((prev) => ({ ...prev, open: false }));
        updateLocalSurvey(swapped);
      },
    });
  };

  // Returns true when the swap path handled the request (confirmation opened, or refused with a toast), so
  // the caller does not fall back to removing translations.
  const swapDefaultIfPossible = (code: string): boolean => {
    if (!canSwapDefault || !defaultLanguage) return false;
    if (!localSurvey.languages.some((surveyLanguage) => surveyLanguage.language.code === code)) return false;
    // Nothing translated yet: there is no text to promote, so it keeps the remove-and-change flow.
    if (computeTranslationProgress(translatableStrings, code).translated === 0) return false;

    const result = swapDefaultLanguage(localSurvey, code);
    if (result.ok) {
      openSwapDefaultConfirmation(code, defaultLanguage.code, result.survey);
    } else if (result.reason === "incomplete") {
      toast.error(
        t("workspace.surveys.edit.change_default_incomplete", {
          language: getLanguageLabel(code, locale) ?? code,
          count: result.missingCount,
        })
      );
    }
    return true;
  };

  const handleMakeDefault = (code: string) => {
    if (swapDefaultIfPossible(code)) return;
    const language =
      workspaceLanguages.find((l) => l.code === code) ??
      localSurvey.languages.find((sl) => sl.language.code === code)?.language;
    if (!language || isRemovalLocked()) return;
    openChangeDefaultConfirmation(() => updateLocalSurvey(makeLanguageSoleDefault(localSurvey, language)));
  };

  return { handleChangeDefault, handleMakeDefault, renderDefaultChangeItem };
};

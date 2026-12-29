"use client";

import { type Dispatch, type SetStateAction, useEffect, useMemo, useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { Language } from "@formbricks/database/prisma-browser";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { TSurvey, TSurveyLanguage } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { addMultiLanguageLabels, extractLanguageCodes, getEnabledLanguages } from "@/lib/i18n/utils";
import { hasTranslations } from "@/modules/translations/lib/translation-texts";
import { applyAutoSelectLanguageRule } from "../lib/auto-select-language";
import { hasLockedTranslations } from "../lib/published-translation-lock";
import { toTranslationTexts } from "../lib/translation-texts";
import {
  computeTranslationProgress,
  extractTranslatableStrings,
  removeLanguageKeysFromSurvey,
} from "../lib/utils";
import { type TConfirmationModalInfo, useDefaultLanguageChange } from "./use-default-language-change";

interface UseSurveyLanguagesInput {
  localSurvey: TSurvey;
  /** The survey as stored: what the published lock compares the translations against. */
  persistedSurvey: TSurvey;
  /** How many responses the survey has: a default swap is only lossless while there are none. */
  responseCount: number;
  setLocalSurvey: Dispatch<SetStateAction<TSurvey>>;
  /** Makes the next change an undo step of its own. */
  startUndoStep: () => void;
  workspaceLanguages: Language[];
  locale: TUserLocale;
  setHasIncompleteTranslations: (has: boolean) => void;
}

/**
 * The editor Language tab's state and every change it makes to the survey's languages: the default
 * language, adding, hiding and removing a language. A change that removes text asks first, through the
 * confirmation this returns.
 */
export const useSurveyLanguages = ({
  localSurvey,
  persistedSurvey,
  responseCount,
  setLocalSurvey,
  startUndoStep,
  workspaceLanguages,
  locale,
  setHasIncompleteTranslations,
}: UseSurveyLanguagesInput) => {
  const { t } = useTranslation();
  const [confirmationModalInfo, setConfirmationModalInfo] = useState<TConfirmationModalInfo>({
    title: "",
    open: false,
    body: "",
    buttonText: "",
    onConfirm: () => {},
  });

  const defaultLanguage = useMemo(
    () => localSurvey.languages.find((l) => l.default)?.language,
    [localSurvey.languages]
  );

  const translatableStrings = useMemo(() => extractTranslatableStrings(localSurvey, t), [localSurvey, t]);

  const translationTexts = useMemo(() => toTranslationTexts(translatableStrings), [translatableStrings]);

  const enabledLanguages = getEnabledLanguages(localSurvey.languages);

  const otherLanguages = useMemo(
    () => localSurvey.languages.filter((l) => !l.default),
    [localSurvey.languages]
  );
  const addableLanguages = workspaceLanguages.filter(
    ({ code }) => !localSurvey.languages.some(({ language }) => language.code === code)
  );

  // Track incomplete translations
  useEffect(() => {
    const hasIncomplete = otherLanguages
      .filter(({ enabled }) => enabled)
      .some((lang) => {
        const progress = computeTranslationProgress(translatableStrings, lang.language.code);
        return progress.percentage < 100;
      });
    setHasIncompleteTranslations(hasIncomplete);
  }, [otherLanguages, translatableStrings, setHasIncompleteTranslations]);

  // Every language change made here goes through this, so "Use browser language by default" turns on
  // with the first added language and is reset with the last removed one (see the rule's docs). Each is one
  // undo step, however quickly it follows the last change.
  const updateLocalSurvey = (updatedSurvey: TSurvey) => {
    startUndoStep();
    setLocalSurvey(applyAutoSelectLanguageRule(localSurvey, updatedSurvey));
  };

  const updateSurveyTranslations = (survey: TSurvey, updatedLanguages: TSurveyLanguage[]) => {
    const translatedSurveyResult = addMultiLanguageLabels(
      // It writes into the texts it is given, which the undo history still holds.
      structuredClone(survey),
      extractLanguageCodes(updatedLanguages)
    );
    const updatedSurvey = { ...translatedSurveyResult, languages: updatedLanguages };
    updateLocalSurvey(updatedSurvey);
  };

  // Answers are stored as the option text, so a published survey keeps the translations it already has:
  // removing a language, or changing the default (which removes them all), would be refused on save.
  const isRemovalLocked = (languageCode?: string): boolean => {
    if (!hasLockedTranslations(persistedSurvey, languageCode)) return false;
    toast.error(t("workspace.surveys.edit.lock_explanation_language_removal"));
    return true;
  };

  const handleDefaultLanguageChange = (languageCode: string) => {
    const language = workspaceLanguages.find((lang) => lang.code === languageCode);
    if (!language) return;

    let languageExists = false;
    const newLanguages =
      localSurvey.languages.map((lang) => {
        if (lang.language.code === language.code) {
          languageExists = true;
          return { ...lang, default: true };
        }
        return { ...lang, default: false };
      }) ?? [];

    if (!languageExists) {
      newLanguages.push({ enabled: true, default: true, language });
    }

    // The default language is always keyed as "default" throughout the survey object. Strip any
    // stale/empty code key for the promoted language so it can never end up as the default while
    // its own code key sits empty next to a populated "default" — the state that makes the response
    // API reject valid choice answers (ENG-2001).
    const cleanedSurvey = removeLanguageKeysFromSurvey(localSurvey, language.code);

    updateLocalSurvey({ ...cleanedSurvey, languages: newLanguages });
  };

  const handleAddLanguage = (code: string) => {
    const language = addableLanguages.find((l) => l.code === code);
    if (!language) return;
    const updatedLanguages: TSurveyLanguage[] = [
      ...localSurvey.languages,
      { enabled: true, default: false, language },
    ];
    updateSurveyTranslations(localSurvey, updatedLanguages);
  };

  // A hidden language keeps its translations; showing it seeds the keys of texts added since.
  const handleShownChange = (code: string, isShown: boolean) => {
    const updatedLanguages = localSurvey.languages.map((l) =>
      l.language.code === code ? { ...l, enabled: isShown } : l
    );
    if (isShown) updateSurveyTranslations(localSurvey, updatedLanguages);
    else updateLocalSurvey({ ...localSurvey, languages: updatedLanguages });
  };

  // Fully strips the language's keys from the survey object (not just blanks the strings) so a removed
  // language can never linger and later corrupt the default (ENG-2001).
  const removeLanguage = (code: string) =>
    updateLocalSurvey({
      ...removeLanguageKeysFromSurvey(localSurvey, code),
      languages: localSurvey.languages.filter((l) => l.language.code !== code),
    });

  const handleRemoveLanguage = (code: string) => {
    if (isRemovalLocked(code)) return;
    // The welcome card counts while it is off too: removing the language deletes its texts as well.
    const everyText = toTranslationTexts(
      extractTranslatableStrings(
        { ...localSurvey, welcomeCard: { ...localSurvey.welcomeCard, enabled: true } },
        t
      )
    );
    if (!hasTranslations(everyText, code)) {
      removeLanguage(code);
      return;
    }
    setConfirmationModalInfo({
      open: true,
      title: t("workspace.translations.remove_language_title", {
        language: getLanguageLabel(code, locale) ?? code,
      }),
      body: t("workspace.surveys.edit.remove_language_body"),
      // Undo brings the language back, so the dialog doesn't call it final.
      description: "",
      buttonText: t("common.remove"),
      buttonVariant: "destructive",
      onConfirm: () => {
        removeLanguage(code);
        setConfirmationModalInfo((prev) => ({ ...prev, open: false }));
      },
    });
  };

  const { handleChangeDefault, handleMakeDefault, renderDefaultChangeItem } = useDefaultLanguageChange({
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
  });

  return {
    confirmationModalInfo,
    setConfirmationModalInfo,
    defaultLanguage,
    otherLanguages,
    addableLanguages,
    translatableStrings,
    translationTexts,
    enabledLanguages,
    updateLocalSurvey,
    handleDefaultLanguageChange,
    handleAddLanguage,
    handleShownChange,
    handleRemoveLanguage,
    handleChangeDefault,
    handleMakeDefault,
    renderDefaultChangeItem,
  };
};

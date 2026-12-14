"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { Language } from "@formbricks/database/prisma-browser";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { TSurvey, TSurveyLanguage } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { addMultiLanguageLabels, extractLanguageCodes, getEnabledLanguages } from "@/lib/i18n/utils";
import { applyAutoSelectLanguageRule } from "../lib/auto-select-language";
import { hasLockedTranslations } from "../lib/published-translation-lock";
import {
  computeTranslationProgress,
  extractTranslatableStrings,
  removeAllTranslations,
  removeLanguageKeysFromSurvey,
} from "../lib/utils";
import { type TConfirmationModalInfo, useDefaultLanguageChange } from "./use-default-language-change";

interface UseSurveyLanguagesInput {
  localSurvey: TSurvey;
  /** The survey as stored: what the published lock compares the translations against. */
  persistedSurvey: TSurvey;
  /** How many responses the survey has: a default swap is only lossless while there are none. */
  responseCount: number;
  setLocalSurvey: (survey: TSurvey) => void;
  workspaceLanguages: Language[];
  locale: TUserLocale;
  setHasIncompleteTranslations: (has: boolean) => void;
}

/**
 * The editor Language tab's state and every change it makes to the survey's languages: turning
 * multi-language on and off, the default language, adding, hiding and removing a language. A change that
 * removes text asks first, through the confirmation this returns.
 */
export const useSurveyLanguages = ({
  localSurvey,
  persistedSurvey,
  responseCount,
  setLocalSurvey,
  workspaceLanguages,
  locale,
  setHasIncompleteTranslations,
}: UseSurveyLanguagesInput) => {
  const { t } = useTranslation();
  const [isMultiLanguageActivated, setIsMultiLanguageActivated] = useState(localSurvey.languages.length > 0);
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

  const enabledLanguages = getEnabledLanguages(localSurvey.languages);

  // Every non-default language to show in the table: the union of workspace languages and languages
  // already stored on the survey. Including survey-only languages (e.g. one later removed from the
  // workspace) guarantees a language present in the survey object always stays visible here, so it
  // can be managed or removed instead of silently lingering in the data (ENG-2001).
  const nonDefaultLanguageCodes = useMemo(() => {
    const codes = new Set<string>();
    workspaceLanguages.forEach((l) => codes.add(l.code));
    localSurvey.languages.forEach((sl) => codes.add(sl.language.code));
    if (defaultLanguage) codes.delete(defaultLanguage.code);
    return [...codes];
  }, [workspaceLanguages, localSurvey.languages, defaultLanguage]);

  // Sync multi-language state: languages emptied on the survey switch it off. Adjusted during render.
  const [syncedSurveyLanguages, setSyncedSurveyLanguages] = useState(localSurvey.languages);
  if (syncedSurveyLanguages !== localSurvey.languages) {
    setSyncedSurveyLanguages(localSurvey.languages);
    if (localSurvey.languages.length === 0) setIsMultiLanguageActivated(false);
  }

  // Track incomplete translations
  useEffect(() => {
    if (!isMultiLanguageActivated || localSurvey.languages.length <= 1) {
      setHasIncompleteTranslations(false);
      return;
    }
    const nonDefaultLangs = localSurvey.languages.filter((l) => !l.default && l.enabled);
    const hasIncomplete = nonDefaultLangs.some((lang) => {
      const progress = computeTranslationProgress(translatableStrings, lang.language.code);
      return progress.percentage < 100;
    });
    setHasIncompleteTranslations(hasIncomplete);
  }, [localSurvey.languages, translatableStrings, isMultiLanguageActivated, setHasIncompleteTranslations]);

  // Every language change made here goes through this, so "Use browser language by default" turns on
  // when multi-language is first activated and off when it is deactivated (see the rule's docs).
  const updateLocalSurvey = (updatedSurvey: TSurvey) => {
    setLocalSurvey(applyAutoSelectLanguageRule(localSurvey, updatedSurvey));
  };

  const updateSurveyTranslations = (survey: TSurvey, updatedLanguages: TSurveyLanguage[]) => {
    const translatedSurveyResult = addMultiLanguageLabels(survey, extractLanguageCodes(updatedLanguages));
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

  const handleActivationSwitch = () => {
    if (isMultiLanguageActivated) {
      if (localSurvey.languages.length > 0) {
        if (isRemovalLocked()) return;
        setConfirmationModalInfo({
          open: true,
          title: t("workspace.surveys.edit.remove_translations"),
          body: t("workspace.surveys.edit.this_action_will_remove_all_the_translations_from_this_survey"),
          buttonText: t("workspace.surveys.edit.remove_translations"),
          buttonVariant: "destructive",
          onConfirm: () => {
            updateLocalSurvey({ ...removeAllTranslations(localSurvey), languages: [] });
            setIsMultiLanguageActivated(false);
            setConfirmationModalInfo((prev) => ({ ...prev, open: false }));
          },
        });
      } else {
        setIsMultiLanguageActivated(false);
      }
    } else {
      setIsMultiLanguageActivated(true);
    }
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

    setConfirmationModalInfo((prev) => ({ ...prev, open: false }));
    updateLocalSurvey({ ...cleanedSurvey, languages: newLanguages });
  };

  const handleToggleLanguage = (code: string) => {
    const surveyLang = localSurvey.languages.find((l) => l.language.code === code);

    if (surveyLang) {
      if (surveyLang.enabled) {
        // Disabling
        const progress = computeTranslationProgress(translatableStrings, code);
        if (progress.translated > 0) {
          // Has translations — just disable, keep translations in survey object
          const updatedLanguages = localSurvey.languages.map((l) =>
            l.language.code === code ? { ...l, enabled: false } : l
          );
          updateLocalSurvey({ ...localSurvey, languages: updatedLanguages });
        } else {
          // No translations — remove from survey object and clean up i18n keys
          const cleanedSurvey = removeLanguageKeysFromSurvey(localSurvey, code);
          const updatedLanguages = localSurvey.languages.filter((l) => l.language.code !== code);
          updateLocalSurvey({ ...cleanedSurvey, languages: updatedLanguages });
        }
      } else {
        // Re-enabling — ensure i18n keys exist for any new translatable strings
        const updatedLanguages = localSurvey.languages.map((l) =>
          l.language.code === code ? { ...l, enabled: true } : l
        );
        updateSurveyTranslations(localSurvey, updatedLanguages);
      }
    } else {
      // Language not in survey — add it with enabled: true
      const language = workspaceLanguages.find((l) => l.code === code);
      if (language) {
        const updatedLanguages: TSurveyLanguage[] = [
          ...localSurvey.languages,
          { enabled: true, default: false, language },
        ];
        updateSurveyTranslations(localSurvey, updatedLanguages);
      }
    }
  };

  const handleRemoveTranslations = (code: string) => {
    if (isRemovalLocked(code)) return;
    const label = getLanguageLabel(code, locale) ?? code;
    const progress = computeTranslationProgress(translatableStrings, code);
    const hasTranslations = progress.translated > 0;
    setConfirmationModalInfo({
      open: true,
      title: `${t("workspace.surveys.edit.remove_translations")}: ${label}`,
      body: hasTranslations
        ? t("workspace.surveys.edit.this_will_remove_the_language_and_all_its_translations")
        : t("workspace.surveys.edit.this_will_remove_the_language_from_this_survey"),
      buttonText: t("workspace.surveys.edit.remove_translations"),
      buttonVariant: "destructive",
      onConfirm: () => {
        // Fully strip the language's keys from the survey object (not just blank the strings) so a
        // removed language can never linger and later corrupt the default (ENG-2001).
        const cleanedSurvey = removeLanguageKeysFromSurvey(localSurvey, code);
        const updatedLanguages = localSurvey.languages.filter((l) => l.language.code !== code);
        updateLocalSurvey({ ...cleanedSurvey, languages: updatedLanguages });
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
    onDeactivate: () => setIsMultiLanguageActivated(false),
  });

  return {
    isMultiLanguageActivated,
    confirmationModalInfo,
    setConfirmationModalInfo,
    defaultLanguage,
    translatableStrings,
    enabledLanguages,
    nonDefaultLanguageCodes,
    updateLocalSurvey,
    handleActivationSwitch,
    handleDefaultLanguageChange,
    handleToggleLanguage,
    handleRemoveTranslations,
    handleChangeDefault,
    handleMakeDefault,
    renderDefaultChangeItem,
  };
};

"use client";

import { LanguagesIcon } from "lucide-react";
import { type Dispatch, type SetStateAction, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { useAITranslationAvailability } from "@/modules/ee/ai-translation/hooks/use-ai-translation-availability";
import { AITranslateButton } from "@/modules/translations/components/ai-translate-button";
import { LanguagesTable } from "@/modules/translations/components/languages-table";
import { TranslationsDialog } from "@/modules/translations/components/translations-dialog";
import { getLanguageRow, useAITranslationRun } from "@/modules/translations/hooks/use-ai-translation-run";
import {
  type TTranslationField,
  type TTranslationText,
  hasTranslations,
} from "@/modules/translations/lib/translation-texts";
import { Alert, AlertButton, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { DropdownMenuItem } from "@/modules/ui/components/dropdown-menu";
import { Switch } from "@/modules/ui/components/switch";
import { BANNER_EXCLUDED_TOOLBAR_ITEMS, bannerRunsToHtml } from "../../lib/banner-text";
import type { TDestinationSurveyOption } from "../../lib/destination-options";
import type { TCreativeEditorForm } from "../../lib/editor-form";
import {
  addCreativeLanguage,
  applyAutoSelectLanguageRule,
  canAutoSelectLanguage,
  getSurveyLanguagesToAdd,
  makeDefaultLanguage,
  setCreativeLanguageEnabled,
} from "../../lib/languages-form";
import { popupHasSurveyItem } from "../../lib/popup";
import { getPopupOverLimitLanguages } from "../../lib/popup-editor";
import { POPUP_MAX_PLAIN_TEXT_LENGTH, POPUP_MAX_TEXT_LENGTH } from "../../lib/popup-limits";
import { getPopupTranslatableTexts, getRunsToStartFrom } from "../../lib/popup-texts";
import {
  fillCreativeTranslations,
  getCreativeTranslationTexts,
  removeLanguageWithTexts,
  toStoredHtml,
  withCreativeTranslation,
} from "../../lib/translation-texts";
import { getUiLocale } from "../../lib/ui-locale";
import { EditorPanel } from "./editor-primitives";
import { PopupTextLimit, showsPopupTextLimit } from "./popup/popup-text-limit";
import { SurveyLanguageWarning } from "./survey-language-warning";

type TSetForm = Dispatch<SetStateAction<TCreativeEditorForm>>;

/**
 * The Language tab (ENG-4003), on every plan: the creative's languages from the workspace's, which are
 * shown to visitors, and their translations. Visitors get the language the site sets, or their
 * browser's when "Use browser language by default" is on (ENG-6871); a missing or hidden translation
 * shows the default language.
 */
export const LanguageTab = ({
  workspaceId,
  form,
  setForm,
  workspaceLanguageCodes,
  survey,
}: Readonly<{
  workspaceId: string;
  form: TCreativeEditorForm;
  setForm: TSetForm;
  /** The workspace's languages a creative can be written in (canonical codes). */
  workspaceLanguageCodes: string[];
  /** The Destination survey picked in the Content tab, if any. */
  survey: TDestinationSurveyOption | null;
}>) => {
  const { t, i18n } = useTranslation();
  const locale = getUiLocale(i18n);
  const { languages } = form;
  // A language with a Text over its caps blocks Save: its row carries a red dot.
  const overLimitCodes =
    form.content.type === "popup"
      ? getPopupOverLimitLanguages(
          form.content,
          languages.others.map(({ code }) => code)
        )
      : [];
  const [openCode, setOpenCode] = useState<string | null>(null);
  const [removingCode, setRemovingCode] = useState<string | null>(null);
  const autoSelectId = useId();
  // A Pop-up with a survey inside shows in the language the survey picks, so its own setting is hidden.
  const holdsSurvey = form.content.type === "popup" && popupHasSurveyItem(form.content);
  const nameOf = (code: string) => getLanguageLabel(code, locale) ?? code;
  // Every change here keeps "Use browser language by default" in step with the languages.
  const updateForm = (update: (current: TCreativeEditorForm) => TCreativeEditorForm) =>
    setForm((current) => {
      const next = update(current);
      return { ...next, languages: applyAutoSelectLanguageRule(current.languages, next.languages) };
    });
  const setLanguages = (
    update: (current: TCreativeEditorForm["languages"]) => TCreativeEditorForm["languages"]
  ) => updateForm((current) => ({ ...current, languages: update(current.languages) }));

  const usedCodes = new Set([languages.defaultLanguage, ...languages.others.map(({ code }) => code)]);
  const addableCodes = workspaceLanguageCodes.filter((code) => !usedCodes.has(code));
  const surveyCodesToAdd = getSurveyLanguagesToAdd(survey?.languages, addableCodes);
  const addSurveyLanguages = () =>
    setLanguages((current) =>
      surveyCodesToAdd.reduce((added, code) => addCreativeLanguage(added, code), current)
    );

  const texts = getCreativeTranslationTexts(form, t);
  const availability = useAITranslationAvailability(workspaceId);
  const run = useAITranslationRun({
    workspaceId,
    defaultLanguageCode: languages.defaultLanguage,
    texts,
    applyTranslations: (code, results) =>
      setForm((current) => fillCreativeTranslations(current, code, results, t)),
  });
  const withName = (code: string) => ({ code, name: nameOf(code) });
  const languageRows = languages.others.map(({ code, enabled }) => ({
    ...withName(code),
    isShown: enabled,
    hasError: overLimitCodes.includes(code),
    ...getLanguageRow(texts, code, run),
  }));

  const remove = (code: string) => updateForm((current) => removeLanguageWithTexts(current, code, t));
  const setTranslation = (code: string, key: string, value: string) =>
    setForm((current) => withCreativeTranslation(current, key, code, value));

  const getField = (text: TTranslationText, code: string): TTranslationField => {
    if (!text.isRichText) {
      const { length } = text.translations[code] ?? "";
      return {
        maxLength: POPUP_MAX_PLAIN_TEXT_LENGTH,
        below: showsPopupTextLimit(length, POPUP_MAX_PLAIN_TEXT_LENGTH) ? (
          <PopupTextLimit length={length} max={POPUP_MAX_PLAIN_TEXT_LENGTH} />
        ) : undefined,
      };
    }
    if (form.content.type !== "popup") return {};
    const popupText = getPopupTranslatableTexts(form.content, languages.defaultLanguage).find(
      ({ key }) => key === text.key
    );
    const startRuns = popupText && getRunsToStartFrom(popupText, code, languages.defaultLanguage);
    if (!startRuns) return {};
    return {
      below: (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={run.isRunning}
          onClick={() => setTranslation(code, text.key, bannerRunsToHtml(startRuns))}>
          {t("workspace.creatives.popup.start_from_default_text")}
        </Button>
      ),
    };
  };

  return (
    <>
      <EditorPanel
        title={t("workspace.creatives.editor.languages_title")}
        icon={LanguagesIcon}
        description={t("workspace.creatives.editor.languages_description")}
        action={
          languageRows.length > 0 && (
            <AITranslateButton
              label={t("workspace.translations.translate_all_missing")}
              onClick={() => void run.translateAll(languageRows)}
              availability={availability}
              hasMissing={languageRows.some(({ missingCount }) => missingCount > 0)}
              isRunning={run.isRunning}
            />
          )
        }>
        {holdsSurvey && (
          <p className="text-xs text-slate-500">{t("workspace.creatives.popup.survey_languages_note")}</p>
        )}
        <SurveyLanguageWarning languages={languages} survey={survey} />
        <LanguagesTable
          workspaceId={workspaceId}
          defaultLanguage={withName(languages.defaultLanguage)}
          languages={languageRows}
          addableLanguages={addableCodes.map(withName)}
          isDisabled={run.isRunning}
          onAdd={(code) => {
            run.clearFailure(code);
            setLanguages((current) => addCreativeLanguage(current, code));
          }}
          onOpen={setOpenCode}
          onShownChange={(code, isShown) =>
            setLanguages((current) => setCreativeLanguageEnabled(current, code, isShown))
          }
          onRemove={(code) => (hasTranslations(texts, code) ? setRemovingCode(code) : remove(code))}
          renderMakeDefaultItem={(code) => (
            <DropdownMenuItem onClick={() => updateForm((current) => makeDefaultLanguage(current, code))}>
              {t("workspace.surveys.edit.make_default")}
            </DropdownMenuItem>
          )}
        />

        {survey && surveyCodesToAdd.length > 0 && (
          <Alert variant="info" size="small" alertRole="status">
            {/* Wraps, so a long survey name never cuts off the languages after it. */}
            <AlertDescription className="wrap-anywhere whitespace-normal">
              {t("workspace.creatives.editor.survey_languages_to_add", {
                survey: survey.name,
                languages: surveyCodesToAdd.map(nameOf).join(", "),
              })}
            </AlertDescription>
            <AlertButton onClick={addSurveyLanguages} disabled={run.isRunning}>
              {t("workspace.creatives.editor.add_survey_languages", { count: surveyCodesToAdd.length })}
            </AlertButton>
          </Alert>
        )}

        {!holdsSurvey && (
          <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-4">
            <label htmlFor={autoSelectId} className="space-y-0.5">
              <span className="block text-sm font-medium text-slate-900">
                {t("workspace.creatives.editor.use_visitor_language")}
              </span>
              <span className="block text-xs text-slate-500">
                {t("workspace.creatives.editor.auto_select_browser_language_description")}
              </span>
            </label>
            <Switch
              id={autoSelectId}
              checked={!!languages.autoSelectLanguage}
              disabled={!canAutoSelectLanguage(languages) || run.isRunning}
              onCheckedChange={(autoSelectLanguage) =>
                setLanguages((current) => ({ ...current, autoSelectLanguage }))
              }
            />
          </div>
        )}
      </EditorPanel>

      <ConfirmationModal
        open={removingCode !== null}
        setOpen={(value) => {
          const open = typeof value === "function" ? value(removingCode !== null) : value;
          if (!open) setRemovingCode(null);
        }}
        title={t("workspace.translations.remove_language_title", {
          language: removingCode ? nameOf(removingCode) : "",
        })}
        body={t("workspace.creatives.editor.remove_language_body")}
        buttonText={t("common.remove")}
        buttonVariant="destructive"
        onConfirm={() => {
          if (removingCode) remove(removingCode);
          setRemovingCode(null);
        }}
      />

      {openCode !== null && (
        <TranslationsDialog
          initialCode={openCode}
          onClose={() => setOpenCode(null)}
          defaultLanguageName={nameOf(languages.defaultLanguage)}
          languages={languageRows}
          texts={texts}
          onChange={setTranslation}
          getField={getField}
          getRichTextOptions={() => ({
            disableLists: true,
            excludedToolbarItems: BANNER_EXCLUDED_TOOLBAR_ITEMS,
            isExternalUrlsAllowed: true,
            keepEscapedText: true,
            characterLimit: form.content.type === "popup" ? POPUP_MAX_TEXT_LENGTH : undefined,
            toStoredHtml,
          })}
          availability={availability}
          run={run}
          emptyMessage={t("workspace.creatives.popup.no_texts_to_translate")}
          fitsContent
        />
      )}
    </>
  );
};

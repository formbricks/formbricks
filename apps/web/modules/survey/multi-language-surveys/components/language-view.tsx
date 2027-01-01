"use client";

import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { Language } from "@formbricks/database/prisma-browser";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { md } from "@/lib/markdownIt";
import { useAITranslationAvailability } from "@/modules/ee/ai-translation/hooks/use-ai-translation-availability";
import { useOptionTextUnlocks } from "@/modules/survey/editor/components/option-text-unlocks-context";
import { PublishedLockNotice } from "@/modules/survey/editor/components/published-lock-notice";
import { LanguagesPanel } from "@/modules/translations/components/languages-panel";
import {
  LanguageMenuItem,
  LanguageOption,
  LanguagesTable,
  ManageLanguagesLink,
} from "@/modules/translations/components/languages-table";
import { TranslationsDialog } from "@/modules/translations/components/translations-dialog";
import { getLanguageRow } from "@/modules/translations/hooks/use-ai-translation-run";
import type { TTranslationField, TTranslationText } from "@/modules/translations/lib/translation-texts";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { useSurveyLanguages } from "../hooks/use-survey-languages";
import { useSurveyTranslationRun } from "../hooks/use-survey-translation-run";
import { getTranslationPathOption, isTranslationPathLocked } from "../lib/published-translation-lock";
import { withTranslation } from "../lib/translation-texts";
import { TranslationsWorkbookActions } from "./translations-workbook-actions";

const LANGUAGES_DOCS_URL = "https://formbricks.com/docs/surveys/general-features/multi-language-surveys";

interface LanguageViewProps {
  readonly localSurvey: TSurvey;
  /** The survey as stored: what the published lock compares the translations against. */
  readonly persistedSurvey: TSurvey;
  /** How many responses the survey has: a default swap is only lossless while there are none. */
  readonly responseCount: number;
  readonly setLocalSurvey: Dispatch<SetStateAction<TSurvey>>;
  /** The editor's undo history: which changes made here are one step. */
  readonly history: { startStep: () => void; setIsGrouped: (isGrouped: boolean) => void };
  readonly workspaceLanguages: Language[];
  /** The viewer may manage the workspace, which is what lets a translations upload create a language. */
  readonly canManageWorkspace: boolean;
  readonly onWorkspaceLanguageCreated: (language: Language) => void;
  /** A manual save or publish is in flight; its response would replace the survey a change applies to. */
  readonly isWritePending: boolean;
  readonly locale: TUserLocale;
  readonly setHasIncompleteTranslations: (has: boolean) => void;
  /** The languages the last refused save or publish named: they carry a red dot. */
  readonly blockingCodes: readonly string[];
  /** The language whose missing texts the author asked for from the editor's error list. */
  readonly requestedCode: string | null;
  readonly onRequestClosed: () => void;
}

export const LanguageView = ({
  localSurvey,
  persistedSurvey,
  responseCount,
  setLocalSurvey,
  history: { startStep, setIsGrouped },
  workspaceLanguages,
  canManageWorkspace,
  onWorkspaceLanguageCreated,
  isWritePending,
  locale,
  setHasIncompleteTranslations,
  blockingCodes,
  requestedCode,
  onRequestClosed,
}: LanguageViewProps) => {
  const { t } = useTranslation();
  const { workspaceId } = localSurvey;

  const {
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
    defaultChangeLockedReason,
    getRemoveLockedReason,
  } = useSurveyLanguages({
    localSurvey,
    persistedSurvey,
    responseCount,
    setLocalSurvey,
    startUndoStep: startStep,
    workspaceLanguages,
    locale,
    setHasIncompleteTranslations,
  });
  const { unlockedOptionTexts, unlockOptionText } = useOptionTextUnlocks();
  const availability = useAITranslationAvailability(workspaceId);
  const { run, openCode, openDialog, closeDialog } = useSurveyTranslationRun({
    workspaceId,
    defaultLanguageCode: defaultLanguage?.code,
    texts: translationTexts,
    setLocalSurvey,
    isWritePending,
    setIsGrouped,
    requestedCode,
    onRequestClosed,
  });

  const withName = ({ code }: { code: string }) => ({ code, name: getLanguageLabel(code, locale) ?? code });
  const languageRows = otherLanguages.map(({ language, enabled }) => ({
    ...withName(language),
    isShown: enabled,
    hasError: blockingCodes.includes(language.code),
    ...getLanguageRow(translationTexts, language.code, run),
  }));

  const handleLanguageSwitchToggle = () => {
    startStep();
    setLocalSurvey({ ...localSurvey, showLanguageSwitch: !localSurvey.showLanguageSwitch });
  };

  const handleAutoSelectLanguageToggle = () => {
    startStep();
    setLocalSurvey({ ...localSurvey, autoSelectLanguage: !localSurvey.autoSelectLanguage });
  };

  const handleTranslationChange = (code: string, path: string, value: string) => {
    const text = translatableStrings.find((string) => string.path === path);
    if (text) setLocalSurvey((current) => withTranslation(current, text, code, value));
  };

  /** Whether saving needs the text. An option text the published survey already has in this language is locked until it is unlocked. */
  const getField = ({ key, isRequired }: TTranslationText, code: string): TTranslationField => {
    if (!isTranslationPathLocked(localSurvey, persistedSurvey, key, code, unlockedOptionTexts)) {
      // A hidden language may have gaps.
      return { isRequired: isRequired && enabledLanguages.some(({ language }) => language.code === code) };
    }
    return {
      isLocked: true,
      aside: (
        <PublishedLockNotice
          kind="optionText"
          className="mt-1"
          onUnlock={() => {
            const option = getTranslationPathOption(localSurvey, key, code);
            if (option) unlockOptionText(option);
          }}
        />
      ),
    };
  };

  return (
    <div className="mt-12 space-y-3 p-5">
      {!defaultLanguage && workspaceLanguages.length === 0 ? (
        <div className="rounded-lg border border-slate-300 bg-white p-6 text-center">
          <p className="mb-3 text-sm text-slate-500">
            {t("workspace.surveys.edit.no_languages_found_add_first_one_to_get_started")}
          </p>
          <ManageLanguagesLink workspaceId={workspaceId} />
        </div>
      ) : (
        <LanguagesPanel
          description={t("workspace.translations.survey_description")}
          docsUrl={LANGUAGES_DOCS_URL}
          languages={languageRows}
          availability={availability}
          run={run}
          options={
            <>
              <AdvancedOptionToggle
                customContainerClass="px-0 pt-0"
                htmlId="languageSwitch"
                disabled={enabledLanguages.length <= 1 || run.isRunning}
                isChecked={!!localSurvey.showLanguageSwitch}
                onToggle={handleLanguageSwitchToggle}
                title={t("workspace.surveys.edit.show_language_switch")}
                description={t(
                  "workspace.surveys.edit.enable_participants_to_switch_the_survey_language_at_any_point_during_the_survey"
                )}
              />

              <AdvancedOptionToggle
                customContainerClass="px-0 pt-0"
                htmlId="autoSelectLanguage"
                disabled={enabledLanguages.length <= 1 || run.isRunning}
                isChecked={!!localSurvey.autoSelectLanguage}
                onToggle={handleAutoSelectLanguageToggle}
                title={t("workspace.surveys.edit.auto_select_browser_language")}
                description={t("workspace.surveys.edit.auto_select_browser_language_description")}
              />
            </>
          }>
          {defaultLanguage ? (
            <LanguagesTable
              workspaceId={workspaceId}
              defaultLanguage={withName(defaultLanguage)}
              languages={languageRows}
              addableLanguages={addableLanguages.map(withName)}
              // A save's answer replaces the survey, so what is changed until then would be lost.
              isDisabled={run.isRunning || isWritePending}
              onAdd={(code) => {
                run.clearFailure(code);
                handleAddLanguage(code);
              }}
              onOpen={openDialog}
              onShownChange={handleShownChange}
              onRemove={handleRemoveLanguage}
              getRemoveLockedReason={getRemoveLockedReason}
              onMakeDefault={handleMakeDefault}
              makeDefaultLockedReason={defaultChangeLockedReason}
              defaultLanguageMenu={
                <LanguageMenuItem lockedReason={defaultChangeLockedReason} onSelect={handleChangeDefault}>
                  {t("workspace.surveys.edit.change_default")}
                </LanguageMenuItem>
              }>
              {/* Offered even before any other language: sending an English-only survey out for translation is
                  the main use, and a new column in the file adds the language. */}
              <TranslationsWorkbookActions
                localSurvey={localSurvey}
                persistedSurvey={persistedSurvey}
                workspaceLanguages={workspaceLanguages}
                canManageWorkspace={canManageWorkspace}
                onWorkspaceLanguageCreated={onWorkspaceLanguageCreated}
                isUploadDisabled={isWritePending || run.isRunning}
                locale={locale}
                onApply={updateLocalSurvey}
              />
            </LanguagesTable>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="survey-default-language">{t("workspace.surveys.edit.default_language")}</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Select onValueChange={handleDefaultLanguageChange}>
                  <SelectTrigger id="survey-default-language" className="w-56 text-sm">
                    <SelectValue placeholder={t("common.select_language")} />
                  </SelectTrigger>
                  <SelectContent>
                    {workspaceLanguages.map(withName).map(({ code, name }) => (
                      <SelectItem key={code} value={code}>
                        <LanguageOption name={name} code={code} />
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <ManageLanguagesLink workspaceId={workspaceId} />
              </div>
            </div>
          )}
        </LanguagesPanel>
      )}

      <ConfirmationModal
        buttonText={confirmationModalInfo.buttonText}
        buttonVariant={confirmationModalInfo.buttonVariant}
        onConfirm={confirmationModalInfo.onConfirm}
        open={confirmationModalInfo.open}
        setOpen={(value) => {
          const open = typeof value === "function" ? value(confirmationModalInfo.open) : value;
          setConfirmationModalInfo((prev) => ({ ...prev, open }));
        }}
        body={confirmationModalInfo.body}
        description={confirmationModalInfo.description}
        title={confirmationModalInfo.title}
      />

      {openCode !== null && defaultLanguage && (
        <TranslationsDialog
          initialCode={openCode}
          initialMissingOnly={requestedCode !== null}
          onClose={closeDialog}
          defaultLanguageName={withName(defaultLanguage).name}
          languages={languageRows}
          texts={translationTexts}
          onChange={handleTranslationChange}
          getField={getField}
          getRichTextOptions={({ group }, code) => ({
            disableLists: true,
            unwrapSingleCellTables: true,
            excludedToolbarItems: ["blockType"],
            localSurvey,
            elementId: group?.id,
            selectedLanguageCode: code,
            toEditorHtml: (value) => md.render(value),
          })}
          availability={availability}
          run={run}
        />
      )}
    </div>
  );
};

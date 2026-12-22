"use client";

import { ArrowUpRight, EllipsisVerticalIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Language } from "@formbricks/database/prisma-browser";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { cn } from "@/lib/cn";
import { useAITranslationAvailability } from "@/modules/ee/ai-translation/hooks/use-ai-translation-availability";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { Switch } from "@/modules/ui/components/switch";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useSurveyLanguages } from "../hooks/use-survey-languages";
import { computeTranslationProgress, getProgressColor, getProgressTextColor } from "../lib/utils";
import { ManageTranslationsModal } from "./manage-translations-modal";
import { TranslationsWorkbookActions } from "./translations-workbook-actions";

interface LanguageViewProps {
  readonly localSurvey: TSurvey;
  /** The survey as stored: what the published lock compares the translations against. */
  readonly persistedSurvey: TSurvey;
  /** How many responses the survey has: a default swap is only lossless while there are none. */
  readonly responseCount: number;
  readonly setLocalSurvey: (survey: TSurvey) => void;
  readonly workspaceLanguages: Language[];
  /** The viewer may manage the workspace, which is what lets a translations upload create a language. */
  readonly canManageWorkspace: boolean;
  readonly onWorkspaceLanguageCreated: (language: Language) => void;
  /** A manual save or publish is in flight; its response would replace the survey an upload applies to. */
  readonly isWritePending: boolean;
  readonly locale: TUserLocale;
  readonly setHasIncompleteTranslations: (has: boolean) => void;
}

const LanguageOptionsTrigger = ({ language }: { readonly language: string }) => {
  const { t } = useTranslation();
  const label = t("workspace.surveys.edit.language_options", { language });

  return (
    <TooltipRenderer tooltipContent={label}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} className="size-6 rounded-sm">
          <EllipsisVerticalIcon className="size-4 text-slate-500" />
        </Button>
      </DropdownMenuTrigger>
    </TooltipRenderer>
  );
};

export const LanguageView = ({
  localSurvey,
  persistedSurvey,
  responseCount,
  setLocalSurvey,
  workspaceLanguages,
  canManageWorkspace,
  onWorkspaceLanguageCreated,
  isWritePending,
  locale,
  setHasIncompleteTranslations,
}: LanguageViewProps) => {
  const { t } = useTranslation();
  const { workspaceId } = localSurvey;

  const {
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
  } = useSurveyLanguages({
    localSurvey,
    persistedSurvey,
    responseCount,
    setLocalSurvey,
    workspaceLanguages,
    locale,
    setHasIncompleteTranslations,
  });
  const { isAIAvailable, aiUnavailableReason } = useAITranslationAvailability(localSurvey.id);
  const [translationModalOpen, setTranslationModalOpen] = useState(false);
  const [activeLanguageCode, setActiveLanguageCode] = useState<string>("");

  const languageName = (code: string) => getLanguageLabel(code, locale) ?? code;

  const handleLanguageSwitchToggle = () => {
    setLocalSurvey({ ...localSurvey, showLanguageSwitch: !localSurvey.showLanguageSwitch });
  };

  const handleAutoSelectLanguageToggle = () => {
    setLocalSurvey({ ...localSurvey, autoSelectLanguage: !localSurvey.autoSelectLanguage });
  };

  const openTranslationModal = (code: string) => {
    setActiveLanguageCode(code);
    setTranslationModalOpen(true);
  };

  return (
    <div className="mt-12 space-y-3 p-5">
      {/* Activation toggle — only show when workspace has languages */}
      {workspaceLanguages.length > 0 && (
        <div className="flex items-center gap-4 rounded-lg border border-slate-300 bg-white p-4">
          <Switch
            checked={isMultiLanguageActivated}
            onCheckedChange={handleActivationSwitch}
            id="activate-translations-toggle"
          />
          <div>
            <Label htmlFor="activate-translations-toggle" className="text-base font-semibold text-slate-900">
              {t("workspace.surveys.edit.activate_translations")}
            </Label>
            <p className="text-sm text-slate-500">
              {t("workspace.surveys.edit.present_your_survey_in_multiple_languages")}
            </p>
          </div>
        </div>
      )}

      {isMultiLanguageActivated && (
        <div className="space-y-6 rounded-lg border border-slate-300 bg-white p-6">
          <h3 className="text-base font-semibold text-slate-900">{t("common.survey_languages")}</h3>

          {/* Default language select — only show when no default is set yet */}
          {workspaceLanguages.length > 0 && !defaultLanguage && (
            <div className="space-y-2">
              <Label htmlFor="survey-default-language">{t("workspace.surveys.edit.default_language")}</Label>
              <div className="w-56">
                <Select
                  onValueChange={(code) => {
                    setConfirmationModalInfo({
                      open: true,
                      title: t("workspace.surveys.edit.set_default_language_question", {
                        language: languageName(code),
                      }),
                      body: t(
                        "workspace.surveys.edit.once_set_the_default_language_for_this_survey_can_only_be_changed_by_disabling_the_multi_language_option_and_deleting_all_translations"
                      ),
                      buttonText: t("workspace.surveys.edit.set_default_language"),
                      buttonVariant: "default",
                      onConfirm: () => handleDefaultLanguageChange(code),
                    });
                  }}>
                  <SelectTrigger id="survey-default-language" className="w-full text-sm">
                    <SelectValue placeholder={t("common.select_language")} />
                  </SelectTrigger>
                  <SelectContent>
                    {workspaceLanguages.map((lang) => (
                      <SelectItem key={lang.id} value={lang.code}>
                        {languageName(lang.code)} ({lang.code})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {/* Languages table — show all workspace languages */}
          {defaultLanguage && workspaceLanguages.length > 0 && (
            <div className="overflow-hidden rounded-lg border border-slate-300">
              <table className="w-full text-sm">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-medium text-slate-600">
                      {t("common.language")}
                    </th>
                    <th className="px-4 py-2.5 text-left font-medium text-slate-600">
                      {t("workspace.surveys.edit.code")}
                    </th>
                    <th className="px-4 py-2.5 text-left font-medium text-slate-600">
                      {t("workspace.surveys.edit.translated")}
                    </th>
                    <th className="px-4 py-2.5 text-left font-medium text-slate-600">
                      {t("workspace.surveys.edit.visible")}
                    </th>
                    <th className="w-12 px-4 py-2.5" aria-label={t("common.actions")} />
                  </tr>
                </thead>
                <tbody>
                  {/* Default language row */}
                  <tr className="border-t border-slate-200">
                    <td className="px-4 py-3 font-medium text-slate-800">
                      {languageName(defaultLanguage.code)}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{defaultLanguage.code}</td>
                    <td className="px-4 py-3">
                      <Badge type="gray" size="normal" text={t("common.default")} />
                    </td>
                    <td className="px-4 py-3">
                      <Switch
                        aria-label={t("workspace.surveys.edit.show_language", {
                          language: languageName(defaultLanguage.code),
                        })}
                        checked
                        disabled
                      />
                    </td>
                    <td className="px-4 py-3">
                      <DropdownMenu>
                        <LanguageOptionsTrigger language={languageName(defaultLanguage.code)} />
                        <DropdownMenuContent align="end">
                          {renderDefaultChangeItem(
                            t("workspace.surveys.edit.change_default"),
                            handleChangeDefault
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                  </tr>

                  {/* Non-default rows — every workspace language plus any language already stored on
                      the survey (union), so a survey language is always visible and removable. */}
                  {nonDefaultLanguageCodes.map((code) => {
                    const surveyLang = localSurvey.languages.find((sl) => sl.language.code === code);
                    const inSurvey = !!surveyLang;
                    const enabled = surveyLang?.enabled ?? false;
                    const progress = inSurvey ? computeTranslationProgress(translatableStrings, code) : null;

                    return (
                      <tr
                        key={code}
                        className={cn(
                          "border-t border-slate-200",
                          inSurvey && "cursor-pointer hover:bg-slate-50"
                        )}
                        onClick={() => {
                          if (inSurvey) {
                            openTranslationModal(code);
                          }
                        }}>
                        <td className="px-4 py-3 font-medium text-slate-800">{languageName(code)}</td>
                        <td className="px-4 py-3 text-slate-600">{code}</td>
                        <td className="px-4 py-3">
                          {inSurvey && progress && (
                            <div className="flex items-center gap-2">
                              <div className="h-2 w-24 overflow-hidden rounded-full bg-slate-200">
                                <div
                                  className={cn(
                                    "h-full rounded-full transition-all",
                                    getProgressColor(progress.percentage)
                                  )}
                                  style={{ width: `${progress.percentage}%` }}
                                />
                              </div>
                              <span
                                className={cn(
                                  "text-xs font-medium",
                                  getProgressTextColor(progress.percentage)
                                )}>
                                {progress.translated}/{progress.total}
                              </span>
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                          <Switch
                            aria-label={t("workspace.surveys.edit.show_language", {
                              language: languageName(code),
                            })}
                            checked={enabled}
                            onCheckedChange={() => handleToggleLanguage(code)}
                          />
                        </td>
                        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                          <DropdownMenu>
                            <LanguageOptionsTrigger language={languageName(code)} />
                            <DropdownMenuContent align="end">
                              {renderDefaultChangeItem(t("workspace.surveys.edit.make_default"), () =>
                                handleMakeDefault(code)
                              )}
                              {inSurvey && (
                                <>
                                  <DropdownMenuItem onClick={() => openTranslationModal(code)}>
                                    {t("workspace.surveys.edit.manage_translations")}
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    className="text-red-600 focus:text-red-600"
                                    onClick={() => handleRemoveTranslations(code)}>
                                    {t("workspace.surveys.edit.remove_translations")}
                                  </DropdownMenuItem>
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Manage workspace languages link, and the translations workbook on the right */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button asChild size="sm" variant="secondary">
              <Link href={`/workspaces/${workspaceId}/settings/workspace/languages`} target="_blank">
                {t("workspace.surveys.edit.manage_languages")}
                <ArrowUpRight className="ml-1 size-4" />
              </Link>
            </Button>
            {/* Shown once a default language is set, even before any other language: sending an English-only
                survey out for translation is the main use, and a new column in the file adds the language. */}
            <TranslationsWorkbookActions
              localSurvey={localSurvey}
              persistedSurvey={persistedSurvey}
              workspaceLanguages={workspaceLanguages}
              canManageWorkspace={canManageWorkspace}
              onWorkspaceLanguageCreated={onWorkspaceLanguageCreated}
              isWritePending={isWritePending}
              locale={locale}
              onApply={updateLocalSurvey}
              showButtons={defaultLanguage !== undefined}
            />
          </div>

          {/* Show language switcher toggle */}
          <AdvancedOptionToggle
            customContainerClass="px-0 pt-0"
            htmlId="languageSwitch"
            disabled={enabledLanguages.length <= 1}
            isChecked={!!localSurvey.showLanguageSwitch}
            onToggle={handleLanguageSwitchToggle}
            title={t("workspace.surveys.edit.show_language_switch")}
            description={t(
              "workspace.surveys.edit.enable_participants_to_switch_the_survey_language_at_any_point_during_the_survey"
            )}
            childBorder={true}
          />

          {/* Use browser language by default toggle */}
          <AdvancedOptionToggle
            customContainerClass="px-0 pt-0"
            htmlId="autoSelectLanguage"
            disabled={enabledLanguages.length <= 1}
            isChecked={!!localSurvey.autoSelectLanguage}
            onToggle={handleAutoSelectLanguageToggle}
            title={t("workspace.surveys.edit.auto_select_browser_language")}
            description={t("workspace.surveys.edit.auto_select_browser_language_description")}
            childBorder={true}
          />
        </div>
      )}

      {workspaceLanguages.length === 0 && (
        <div className="rounded-lg border border-slate-300 bg-white p-6 text-center">
          <p className="text-sm text-slate-500">
            {t("workspace.surveys.edit.no_languages_found_add_first_one_to_get_started")}
          </p>
          <Button asChild size="sm" variant="secondary" className="mt-3">
            <Link href={`/workspaces/${workspaceId}/settings/workspace/languages`} target="_blank">
              {t("workspace.surveys.edit.manage_languages")}
              <ArrowUpRight className="ml-1 size-4" />
            </Link>
          </Button>
        </div>
      )}

      {/* Confirmation modal */}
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

      {/* Translations modal */}
      <ManageTranslationsModal
        open={translationModalOpen}
        setOpen={setTranslationModalOpen}
        localSurvey={localSurvey}
        setLocalSurvey={setLocalSurvey}
        languageCode={activeLanguageCode}
        languageName={languageName(activeLanguageCode)}
        defaultLanguageName={defaultLanguage ? languageName(defaultLanguage.code) : ""}
        defaultLanguageCode={defaultLanguage?.code ?? ""}
        persistedSurvey={persistedSurvey}
        workspaceId={workspaceId}
        isAIAvailable={isAIAvailable}
        aiUnavailableReason={aiUnavailableReason}
      />
    </div>
  );
};

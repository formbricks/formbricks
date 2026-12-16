"use client";

import { ArrowLeftIcon, UploadIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import type { TUserLocale } from "@formbricks/types/user";
import { V3_SURVEY_GENERATE_ALLOWED_LANGUAGES } from "@/app/api/v3/surveys/generate/schemas";
import type { TAIUnavailableReason } from "@/lib/ai/service";
import { AIUnavailableAlert } from "@/modules/ai/components/ai-unavailable-alert";
import { landFocusOnDraft } from "@/modules/survey/components/template-list/components/ai-draft-preview";
import { DraftReviewPanel } from "@/modules/survey/components/template-list/components/draft-review-panel";
import { SourceChip } from "@/modules/survey/components/template-list/components/source-chip";
import { useCreateSurveyWithAI } from "@/modules/survey/components/template-list/hooks/use-create-survey-with-ai";
import {
  AI_SURVEY_PROMPT_MAX_LENGTH,
  getHelperPrompts,
} from "@/modules/survey/components/template-list/lib/ai-create-utils";
import { AiIcon, AiStatusLine } from "@/modules/ui/components/ai";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

// Radix Select cannot hold an empty value, so "match my prompt" needs a sentinel of its own.
const MATCH_PROMPT_LANGUAGE = "match-prompt";

type CreateWithAIFormProps = {
  workspaceId: string;
  language: TUserLocale;
  isAIAvailable: boolean;
  aiUnavailableReason?: TAIUnavailableReason;
  onSuccess: (surveyId: string) => void;
  onCancel?: () => void;
  showCancel?: boolean;
  /**
   * The host supplies the footer *shell* only — `<DialogFooter>` in a dialog, a plain row on a
   * page. The buttons themselves are built here, because with three states and state-dependent
   * actions every host would otherwise duplicate the same switch.
   */
  renderFooter?: (footer: ReactNode) => ReactNode;
  promptInputRef?: React.Ref<HTMLTextAreaElement>;
  /** True while the host is navigating away, so the review primary can stay in its loading state. */
  isHostNavigating?: boolean;
  /** Reports whether closing now would discard an in-flight generation or an unopened draft. */
  onUnsavedWorkChange?: (hasUnsavedWork: boolean) => void;
  /** Reports whether a generation is in flight, so the host can word its confirmation. */
  onGeneratingChange?: (isGenerating: boolean) => void;
  /**
   * Opens the import instead, offered on the footer's left while the prompt is written.
   * Left out when the host has no import to offer (no AI: the import would take Formbricks files only).
   */
  onImportInstead?: () => void;
};

export const CreateWithAIForm = ({
  workspaceId,
  language,
  isAIAvailable,
  aiUnavailableReason,
  onSuccess,
  onCancel,
  showCancel = true,
  renderFooter,
  promptInputRef,
  isHostNavigating = false,
  onUnsavedWorkChange,
  onGeneratingChange,
  onImportInstead,
}: Readonly<CreateWithAIFormProps>) => {
  const { t } = useTranslation();

  const {
    prompt,
    setPrompt,
    surveyLanguage,
    setSurveyLanguage,
    submittedPrompt,
    status,
    draft,
    canCreate,
    promptNeedsMoreDetail,
    errorMessage,
    generatingMessages,
    statusIndex,
    isCreatingSurvey,
    handleGenerate,
    handleStop,
    handleRegenerate,
    handleEditPrompt,
    handleBackToDraft,
    handleOpenInEditor,
    clearError,
    hasKeptDraft,
    hasUnsavedWork,
  } = useCreateSurveyWithAI({ workspaceId, language, isAIAvailable, onSuccess });

  const stopButtonRef = useRef<HTMLButtonElement>(null);
  const draftRef = useRef<HTMLElement>(null);

  const isGenerating = status === "generating";
  const isReviewing = status === "review" || status === "creating";

  // The textarea unmounts when generation starts, so without this focus falls to <body> and a
  // keyboard user is stranded. Stop is the only action available, so it is where focus belongs.
  useEffect(() => {
    if (isGenerating) {
      stopButtonRef.current?.focus();
    }
  }, [isGenerating]);

  useEffect(() => {
    onUnsavedWorkChange?.(hasUnsavedWork);
  }, [hasUnsavedWork, onUnsavedWorkChange]);

  useEffect(() => {
    onGeneratingChange?.(isGenerating);
  }, [isGenerating, onGeneratingChange]);

  // On completion focus the draft's scroll container rather than "Open in editor": it is the element
  // that scrolls, and a user pressing Space to read further would otherwise navigate by accident.
  useEffect(() => {
    if (status === "review") {
      landFocusOnDraft(draftRef.current);
    }
  }, [status]);

  const helperPrompts = useMemo(() => getHelperPrompts(t), [t]);

  const surveyLanguageOptions = useMemo(
    () =>
      V3_SURVEY_GENERATE_ALLOWED_LANGUAGES.map((code) => ({
        code,
        label: getLanguageLabel(code, language) ?? code,
      })).sort((left, right) => left.label.localeCompare(right.label, language)),
    [language]
  );

  const handlePromptKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };

  // Nothing on this form can be submitted without AI, so the alert stands on its own rather than
  // sitting above a disabled textarea and an unusable Create button.
  if (!isAIAvailable) {
    return (
      <AIUnavailableAlert
        title={t("workspace.surveys.ai_create.ai_survey_creation")}
        reason={aiUnavailableReason}
        preview={
          // The form as it would be, filled with the first example prompt.
          <div className="flex flex-col gap-3">
            <div className="min-h-24 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800">
              {helperPrompts[0]?.prompt}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-0.5 text-xs text-slate-500">
                {t("workspace.surveys.ai_create.try_prompt")}
              </span>
              {helperPrompts.map((helperPrompt) => (
                <span
                  key={helperPrompt.label}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700">
                  <helperPrompt.Icon className="size-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                  {helperPrompt.label}
                </span>
              ))}
            </div>
            <div className="flex justify-end">
              <Button type="button" variant="ai-primary" tabIndex={-1}>
                <AiIcon tone="ai-light" />
                {t("workspace.surveys.ai_create.create")}
              </Button>
            </div>
          </div>
        }
      />
    );
  }

  const buildFooter = () => {
    if (isGenerating) {
      // One action while generating. A disabled primary next to it would only invite clicking.
      return (
        <Button ref={stopButtonRef} type="button" variant="secondary" onClick={handleStop}>
          {t("workspace.surveys.ai_create.stop")}
        </Button>
      );
    }

    if (isReviewing) {
      return (
        <>
          {showCancel && onCancel && (
            // Closing from review discards a draft nobody has opened, so this routes through the
            // same confirmation the dialog's X and Escape do.
            <Button type="button" variant="secondary" disabled={isCreatingSurvey} onClick={onCancel}>
              {t("common.cancel")}
            </Button>
          )}
          <Button type="button" variant="ai-secondary" disabled={isCreatingSurvey} onClick={handleRegenerate}>
            {/* inherit: the button already carries the AI colour, so the mark sits with the label
                instead of colour-shouting next to it. */}
            <AiIcon tone="inherit" />
            {t("workspace.surveys.ai_create.regenerate")}
          </Button>
          {/* `loading` is right here and wrong while generating: this is an ordinary save, and a
              spinner reads as "saving". Thinking gets the twinkling mark instead. */}
          <Button type="button" loading={isCreatingSurvey || isHostNavigating} onClick={handleOpenInEditor}>
            {t("workspace.surveys.ai_create.open_in_editor")}
          </Button>
        </>
      );
    }

    return (
      <>
        {onImportInstead && (
          // The other way in, on the footer's left, away from the dialog's own actions.
          <TooltipRenderer
            tooltipContent={t("workspace.surveys.ai_create.import_file_hint")}
            triggerClass="flex sm:mr-auto">
            <Button type="button" variant="ghost" className="text-slate-600" onClick={onImportInstead}>
              <UploadIcon aria-hidden="true" />
              {t("workspace.surveys.ai_create.import_file")}
            </Button>
          </TooltipRenderer>
        )}
        {showCancel && onCancel && (
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        )}
        {hasKeptDraft && (
          <Button type="button" variant="secondary" onClick={handleBackToDraft}>
            <ArrowLeftIcon />
            {t("workspace.surveys.ai_create.back_to_draft")}
          </Button>
        )}
        <Button type="submit" variant="ai-primary" disabled={!canCreate}>
          <AiIcon tone="ai-light" />
          {t("workspace.surveys.ai_create.create")}
        </Button>
      </>
    );
  };

  const footer = buildFooter();
  // mt-auto pins the footer to the bottom of the fixed frame, so it does not drift up in the
  // shorter idle state.
  const footerContent = renderFooter ? (
    <div className="mt-auto">{renderFooter(footer)}</div>
  ) : (
    <div className="mt-auto flex justify-end gap-2">{footer}</div>
  );

  const editPromptLabel = t("workspace.surveys.ai_create.edit_prompt");

  /*
    The prompt this draft came from, not the one being typed. Edit prompt keeps the draft, so the live
    text would label an old draft with words that had no part in producing it.
  */
  const promptChip = (
    <SourceChip
      id="ai-prompt-echo"
      label={submittedPrompt}
      srLabel={t("workspace.surveys.ai_create.your_prompt")}
      editLabel={editPromptLabel}
      disabled={isCreatingSurvey}
      onEdit={handleEditPrompt}
    />
  );

  return (
    <form className="flex h-full w-full flex-col space-y-4" onSubmit={handleGenerate}>
      {errorMessage && (
        <Alert variant="error">
          <AlertTitle>{t("common.error")}</AlertTitle>
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      )}

      {isGenerating || isReviewing ? (
        <DraftReviewPanel
          draft={draft}
          isGenerating={isGenerating}
          source={promptChip}
          scrollContainerRef={draftRef}
          status={
            <AiStatusLine isActive={isGenerating} messages={generatingMessages} activeIndex={statusIndex} />
          }
        />
      ) : (
        <>
          <div className="space-y-2">
            <textarea
              ref={promptInputRef}
              id="ai-survey-prompt"
              className="min-h-24 w-full resize-none rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:ring-2 focus:ring-slate-400 focus:ring-offset-1 focus:outline-hidden disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400"
              maxLength={AI_SURVEY_PROMPT_MAX_LENGTH}
              placeholder={t("workspace.surveys.ai_create.prompt_placeholder")}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={handlePromptKeyDown}
              aria-label={t("workspace.surveys.ai_create.prompt_label")}
              aria-describedby={promptNeedsMoreDetail ? "ai-survey-prompt-detail-hint" : undefined}
            />
            {/* Why Create is still disabled for a started prompt: the same rule the server applies. */}
            {promptNeedsMoreDetail && (
              <p id="ai-survey-prompt-detail-hint" className="text-xs text-slate-500">
                {t("workspace.surveys.ai_create.prompt_needs_more_detail")}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <span>
                {t("workspace.surveys.ai_create.characters", {
                  count: prompt.length,
                  max: AI_SURVEY_PROMPT_MAX_LENGTH,
                })}
              </span>
              <span>{t("workspace.surveys.ai_create.shortcut_hint")}</span>
            </div>
          </div>

          {/* Light chips straight under the prompt: examples to fill it with, not actions of the dialog. */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-0.5 text-xs text-slate-500">
              {t("workspace.surveys.ai_create.try_prompt")}
            </span>
            {helperPrompts.map((helperPrompt) => (
              <TooltipRenderer
                key={helperPrompt.label}
                tooltipContent={helperPrompt.prompt}
                triggerClass="flex max-w-full">
                <Button
                  type="button"
                  variant="ghost"
                  className="group h-auto max-w-full gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-normal text-slate-700 hover:bg-slate-50 focus-visible:ring-slate-400 focus-visible:ring-offset-0 [&_svg]:size-3.5"
                  aria-label={`${helperPrompt.label}. ${helperPrompt.prompt}`}
                  onClick={() => {
                    setPrompt(helperPrompt.prompt);
                    clearError();
                  }}>
                  <helperPrompt.Icon
                    className="size-3.5 shrink-0 text-slate-400 transition-colors group-hover:text-slate-600"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 truncate">{helperPrompt.label}</span>
                </Button>
              </TooltipRenderer>
            ))}
          </div>

          <div className="flex flex-col gap-y-2">
            <Label htmlFor="ai-survey-language">{t("workspace.surveys.ai_create.survey_language")}</Label>
            <Select
              value={surveyLanguage ?? MATCH_PROMPT_LANGUAGE}
              onValueChange={(value) => setSurveyLanguage(value === MATCH_PROMPT_LANGUAGE ? null : value)}>
              <SelectTrigger id="ai-survey-language" className="w-full bg-white sm:w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={MATCH_PROMPT_LANGUAGE}>
                  {t("workspace.surveys.ai_create.survey_language_match_prompt")}
                </SelectItem>
                {surveyLanguageOptions.map(({ code, label }) => (
                  <SelectItem key={code} value={code}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </>
      )}

      {footerContent}
    </form>
  );
};

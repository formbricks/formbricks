"use client";

import { type SyntheticEvent, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TUserLocale } from "@formbricks/types/user";
import { isV3SurveyGeneratePromptDetailed } from "@/app/api/v3/surveys/generate/prompt-detail";
import type { TV3SurveyGenerateBody } from "@/app/api/v3/surveys/generate/schemas";
import { streamSurveyGeneration } from "@/modules/survey/components/template-list/lib/ai-generate-stream-client";
import { createV3Survey } from "@/modules/survey/list/lib/v3-surveys-client";
import { type TDraftStreamHandlers, useDraftCreation } from "./use-draft-creation";

const getPromptLabel = (body: TV3SurveyGenerateBody) => body.prompt;

type UseCreateSurveyWithAIProps = {
  workspaceId: string;
  /** The creator's dashboard locale: the fallback when the prompt's own language is unclear. */
  language: TUserLocale;
  isAIAvailable: boolean;
  onSuccess: (surveyId: string) => void;
};

/**
 * Create with AI: a prompt in, a reviewed draft out. The machinery — state machine, snapshot
 * buffering, abort, unload guard — lives in `useDraftCreation`; this hook only supplies the prompt
 * textarea state, the generation stream and the prompt-detail gate.
 */
export const useCreateSurveyWithAI = ({
  workspaceId,
  language,
  isAIAvailable,
  onSuccess,
}: UseCreateSurveyWithAIProps) => {
  const { t } = useTranslation();
  // Deliberately outside the reducer: the prompt is never touched by a transition, so it survives a
  // failed generation without a restore path that could get it wrong.
  const [prompt, setPrompt] = useState("");
  // `null` is "match my prompt". A picked language is sent as `surveyLanguage`, which the generator
  // treats as binding — unlike `language`, which only breaks a tie (ENG-3882).
  const [surveyLanguage, setSurveyLanguage] = useState<string | null>(null);

  // What both entry points need: AI on, and a prompt worth sending. The server's own rule, so Create
  // is never enabled for a prompt the generate route always refuses (ENG-2187).
  const isPromptDetailed = isV3SurveyGeneratePromptDetailed(prompt);
  const hasUsablePrompt = isAIAvailable && isPromptDetailed;
  // Started but too thin: the form says what to add, so a disabled Create is never unexplained.
  const promptNeedsMoreDetail = prompt.trim().length > 0 && !isPromptDetailed;

  const [quotaWait, setQuotaWait] = useState<number | null>(null);
  const stream = useCallback((body: TV3SurveyGenerateBody, { signal, onEvent }: TDraftStreamHandlers) => {
    setQuotaWait(null);
    return streamSurveyGeneration(body, {
      signal,
      onEvent: (event) => {
        if (signal.aborted) return;
        if (event.type === "quota_wait") {
          setQuotaWait(event.seconds);
        } else {
          if (event.type === "error") setQuotaWait(event.retryAfter ?? null);
          onEvent(event);
        }
      },
    });
  }, []);

  const create = useCallback(
    (payload: Parameters<typeof createV3Survey>[0]) => createV3Survey(payload, "ai"),
    []
  );

  const draft = useDraftCreation<TV3SurveyGenerateBody>({
    stream,
    create,
    canSubmit: hasUsablePrompt,
    getSourceLabel: getPromptLabel,
    sourceKind: "prompt",
    onSuccess,
  });
  const { submit, regenerate } = draft;

  const buildBody = useCallback(
    (): TV3SurveyGenerateBody => ({
      workspaceId,
      prompt: prompt.trim(),
      type: "link",
      language,
      ...(surveyLanguage ? { surveyLanguage } : {}),
    }),
    [language, prompt, surveyLanguage, workspaceId]
  );

  const handleGenerate = useCallback(
    (event: SyntheticEvent<HTMLFormElement>) => submit(buildBody(), event),
    [buildBody, submit]
  );

  const handleRegenerate = useCallback(() => regenerate(buildBody()), [buildBody, regenerate]);

  /**
   * The ladder only lists phases that have actually been reached. Until the model emits its first
   * JSON — which for a reasoning model is most of the wait — there is no real progress to report, so
   * the line runs uncontrolled over the two phases that are true regardless, and real signal takes
   * over the moment it arrives.
   */
  const { generatingMessages, statusIndex } = useMemo(() => {
    if (quotaWait !== null) {
      return {
        generatingMessages: [t("workspace.surveys.ai_create.status_quota_wait", { seconds: quotaWait })],
        statusIndex: 0,
      };
    }

    const messages = [
      t("workspace.surveys.ai_create.status_starting"),
      t("workspace.surveys.ai_create.status_planning"),
    ];

    if (draft.draft.name) {
      messages.push(t("workspace.surveys.ai_create.status_writing_title"));
    }

    if (draft.draft.questions.length > 0) {
      messages.push(
        t("workspace.surveys.ai_create.status_writing_questions", {
          count: draft.draft.questions.length,
        })
      );
    }

    return {
      generatingMessages: messages,
      statusIndex: messages.length > 2 ? messages.length - 1 : undefined,
    };
  }, [draft.draft.name, draft.draft.questions.length, quotaWait, t]);

  return {
    prompt,
    setPrompt,
    surveyLanguage,
    setSurveyLanguage,
    status: draft.status,
    draft: draft.draft,
    /** The prompt the draft on screen came from, which is not always the one in the textarea. */
    submittedPrompt: draft.sourceLabel,
    canCreate: draft.canCreate,
    promptNeedsMoreDetail,
    errorMessage:
      draft.state.errorCode === "ai_quota_exceeded" && quotaWait !== null && quotaWait > 0
        ? t("workspace.surveys.import.errors.ai_busy", { seconds: quotaWait })
        : draft.errorMessage,
    generatingMessages,
    statusIndex,
    isNavigatingToEditor: draft.isNavigatingToEditor,
    isCreatingSurvey: draft.isCreatingSurvey,
    handleGenerate,
    handleStop: draft.handleStop,
    handleRegenerate,
    handleEditPrompt: draft.handleEditPrompt,
    handleBackToDraft: draft.handleBackToDraft,
    handleOpenInEditor: draft.handleOpenInEditor,
    clearError: draft.clearError,
    hasKeptDraft: draft.hasKeptDraft,
    hasUnsavedWork: draft.hasUnsavedWork,
  };
};

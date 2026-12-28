"use client";

import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { TUserLocale } from "@formbricks/types/user";
import { CreateWithAIForm } from "@/modules/survey/components/template-list/components/create-with-ai-form";
import { useOpenSurveyEditor } from "@/modules/survey/lib/open-survey-editor";
import { Header } from "@/modules/ui/components/header";

interface CreateSurveyWithAIOnboardingProps {
  workspaceId: string;
  language: TUserLocale;
}

export const CreateSurveyWithAIOnboarding = ({
  workspaceId,
  language,
}: Readonly<CreateSurveyWithAIOnboardingProps>) => {
  const { t } = useTranslation();
  const promptInputRef = useRef<HTMLTextAreaElement>(null);
  const openSurveyEditor = useOpenSurveyEditor();

  useEffect(() => {
    globalThis.requestAnimationFrame(() => {
      promptInputRef.current?.focus();
    });
  }, []);

  const handleSuccess = (surveyId: string) => {
    openSurveyEditor({ workspaceId, surveyId, mode: "cx" });
  };

  return (
    <div className="flex min-h-full w-full max-w-xl flex-col items-center gap-y-8 px-4">
      <Header
        title={t("workspace.surveys.ai_create.dialog_title")}
        subtitle={t("workspace.surveys.ai_create.dialog_description")}
      />
      <CreateWithAIForm
        workspaceId={workspaceId}
        language={language}
        isAIAvailable
        onSuccess={handleSuccess}
        promptInputRef={promptInputRef}
        showCancel={false}
      />
    </div>
  );
};

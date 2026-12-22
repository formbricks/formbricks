"use client";

import { PencilLineIcon, SquareLibraryIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import posthog from "posthog-js";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { OnboardingOptionsContainer } from "@/app/(app)/(onboarding)/organizations/components/OnboardingOptionsContainer";
import { CUSTOM_SURVEY_TEMPLATE_ID } from "@/app/lib/templates";
import { getAIUnavailableMessage } from "@/lib/ai/availability";
import type { TAIUnavailableReason } from "@/lib/ai/service";
import { openSurveyEditor } from "@/lib/survey/open-editor";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { useCreateSurveyFromTemplate } from "@/modules/survey/components/template-list/hooks/use-create-survey-from-template";
import { AiGlyph } from "@/modules/ui/components/ai";

type TOnboardingSurveyPath = "scratch" | "template" | "ai";

interface CreateFirstSurveyProps {
  organizationId: string;
  workspaceId: string;
  /** The language the created survey is authored in — see `resolveDefaultSurveyLanguage`. */
  defaultLanguage: string;
  isAIAvailable: boolean;
  aiUnavailableReason?: TAIUnavailableReason;
}

export const CreateFirstSurvey = ({
  organizationId,
  workspaceId,
  defaultLanguage,
  isAIAvailable,
  aiUnavailableReason,
}: Readonly<CreateFirstSurveyProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const createSurveyMutation = useCreateSurveyFromTemplate();

  const trackPathSelected = (path: TOnboardingSurveyPath) => {
    posthog.capture("onboarding_survey_path_selected", {
      path,
      organization_id: organizationId,
      workspace_id: workspaceId,
    });
  };

  const handleStartFromScratch = async () => {
    trackPathSelected("scratch");

    try {
      const survey = await createSurveyMutation.mutateAsync({
        workspaceId,
        templateId: CUSTOM_SURVEY_TEMPLATE_ID,
        source: "custom",
        surveyType: "link",
        defaultLanguage,
      });

      openSurveyEditor({ workspaceId, surveyId: survey.id, mode: "cx" });
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
  };

  const aiDisabledDescription = isAIAvailable ? undefined : getAIUnavailableMessage(aiUnavailableReason, t);

  const options = [
    {
      title: t("workspace.surveys.ai_create.create_with_ai"),
      description: t("organizations.workspaces.new.survey.create_with_ai_description"),
      icon: AiGlyph,
      disabled: !isAIAvailable,
      disabledDescription: aiDisabledDescription,
      onClick: () => {
        trackPathSelected("ai");
        router.push(`/organizations/${organizationId}/workspaces/new/ai`);
      },
    },
    {
      title: t("organizations.workspaces.new.survey.use_template"),
      description: t("organizations.workspaces.new.survey.use_template_description"),
      icon: SquareLibraryIcon,
      onClick: () => {
        trackPathSelected("template");
        router.push(`/organizations/${organizationId}/workspaces/new/templates`);
      },
    },
    {
      title: t("organizations.workspaces.new.survey.start_from_scratch"),
      description: t("organizations.workspaces.new.survey.start_from_scratch_description"),
      icon: PencilLineIcon,
      onClick: () => void handleStartFromScratch(),
      // Still busy after the create: the editor takes a moment to load as a new page.
      isLoading: createSurveyMutation.isPending || createSurveyMutation.isSuccess,
    },
  ];

  return <OnboardingOptionsContainer options={options} />;
};

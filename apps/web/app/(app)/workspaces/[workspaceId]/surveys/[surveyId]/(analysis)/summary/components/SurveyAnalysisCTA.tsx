"use client";

import { BellRing, Eye, LinkIcon, ListRestart, RefreshCcwIcon, SquarePenIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { useWorkspaceContext } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { useResponseFilter } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/response-filter-context";
import { SuccessMessage } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/components/SuccessMessage";
import { AppSurveyDialog } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/components/app-survey/app-survey-dialog";
import { SurveyStatusAction } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/components/SurveyStatusAction";
import { useSurvey } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/context/survey-context";
import { getAIUnavailableMessage } from "@/lib/ai/availability";
import type { TAIUnavailableReason } from "@/lib/ai/service";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { useIsSurveyLinkPaused } from "@/modules/distributions/hooks/use-distributions";
import { getDistributionsPath } from "@/modules/distributions/lib/paths";
import { PreviewSurveyDialog } from "@/modules/survey-preview-link/components/preview-survey-dialog";
import { EditPublicSurveyAlertDialog } from "@/modules/survey/components/edit-public-survey-alert-dialog";
import { getSurveyEditorPath, useOpenSurveyEditor } from "@/modules/survey/lib/open-survey-editor";
import { getSurveyLinkUrl } from "@/modules/survey/lib/survey-link";
import { copySurvey } from "@/modules/survey/list/lib/api-client";
import { getBrandKitCopyNotice } from "@/modules/survey/list/lib/brand-kit-notice";
import { getCustomCssCopyNotice } from "@/modules/survey/list/lib/custom-css-notice";
import { getDistributionCopyNotice } from "@/modules/survey/list/lib/distribution-notice";
import { AiGlyph, AiStatusLine } from "@/modules/ui/components/ai";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { IconBar } from "@/modules/ui/components/iconbar";
import { useBeforeUnloadPrompt } from "@/modules/ui/hooks/use-before-unload-prompt";
import { generateExampleResponses, resetSurvey } from "../lib/api-client";

interface SurveyAnalysisCTAProps {
  isReadOnly: boolean;
  canManage: boolean;
  publicDomain: string;
  responseCount: number;
  aiUnavailableReason: TAIUnavailableReason | null;
  /** The Distributions tab, which is where the Distribute button leads, so it hides there. */
  isOnDistributionsTab?: boolean;
}

export const SurveyAnalysisCTA = ({
  isReadOnly,
  canManage,
  publicDomain,
  responseCount,
  aiUnavailableReason,
  isOnDistributionsTab = false,
}: Readonly<SurveyAnalysisCTAProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const openSurveyEditor = useOpenSurveyEditor();
  const [loading, setLoading] = useState(false);
  const [isAppSurveyDialogOpen, setIsAppSurveyDialogOpen] = useState(false);
  const [isResetModalOpen, setIsResetModalOpen] = useState(false);
  const [isPreviewDialogOpen, setIsPreviewDialogOpen] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isGeneratingExamples, setIsGeneratingExamples] = useState(false);

  const { workspace } = useWorkspaceContext();
  const { survey } = useSurvey();
  const { refreshAnalysisData } = useResponseFilter();
  // The Survey link keeps the survey's ID (ADR 0114). While it takes only invites (a survey that had
  // single-use links on) or is paused, its bare address opens nothing, so it is not copied here.
  const surveyLinkUrl = getSurveyLinkUrl(publicDomain, survey.id);
  const isSurveyLinkPaused = useIsSurveyLinkPaused(survey.id, {
    enabled: survey.type === "link" && !survey.archivedAt,
  });
  let surveyLinkUnavailableReason: string | undefined;
  if (survey.singleUse?.enabled) {
    surveyLinkUnavailableReason = t("workspace.surveys.summary.survey_link_invite_only");
  } else if (isSurveyLinkPaused) {
    surveyLinkUnavailableReason = t("workspace.surveys.summary.survey_link_paused");
  }

  const appSetupCompleted = survey.type === "app" && workspace.appSetupCompleted;

  // The generation is a long request tied to the tab, so a reload mid-run throws away the result the
  // user is waiting on and cannot cheaply ask for again.
  useBeforeUnloadPrompt(() => isGeneratingExamples);

  const duplicateSurveyAndRoute = async (surveyId: string) => {
    setLoading(true);
    try {
      const copy = await copySurvey({ surveyId, targetWorkspaceId: workspace.id });
      toast.success(t("workspace.surveys.survey_duplicated_successfully"));
      const customCssNotice = getCustomCssCopyNotice(copy, t);
      if (customCssNotice) toast.error(customCssNotice, { duration: 8000 });
      const brandKitNotice = getBrandKitCopyNotice(copy, t);
      if (brandKitNotice) toast(brandKitNotice, { duration: 8000 });
      const distributionNotice = getDistributionCopyNotice(copy, t);
      if (distributionNotice) toast(distributionNotice, { duration: 8000 });
      if (customCssNotice || brandKitNotice || distributionNotice) {
        // A new page would drop the notice before anyone can read it.
        router.push(getSurveyEditorPath({ workspaceId: workspace.id, surveyId: copy.id }));
      } else {
        openSurveyEditor({ workspaceId: workspace.id, surveyId: copy.id });
        // The dialog stays busy while the new page loads, so nobody duplicates twice.
        return;
      }
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
    setIsCautionDialogOpen(false);
    setLoading(false);
  };

  const handleCopySurveyLink = async () => {
    try {
      await navigator.clipboard.writeText(surveyLinkUrl);
      toast.success(t("common.copied_to_clipboard"));
    } catch {
      toast.error(t("common.something_went_wrong_please_try_again"));
    }
  };

  const [isCautionDialogOpen, setIsCautionDialogOpen] = useState(false);

  const handleResetSurvey = async () => {
    setIsResetting(true);
    try {
      const result = await resetSurvey(survey.id);
      toast.success(
        t("workspace.surveys.summary.survey_reset_successfully", {
          responseCount: result.deletedResponsesCount,
          displayCount: result.deletedDisplaysCount,
        })
      );
      router.refresh();
      await refreshAnalysisData();
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
    setIsResetting(false);
    setIsResetModalOpen(false);
  };

  const handleGenerateExampleResponses = async () => {
    if (isGeneratingExamples) return;
    setIsGeneratingExamples(true);
    // The status line rides in the loading toast, where the static "Generating..." text used to sit,
    // rather than in the action row: inline it widened the row enough to squeeze the survey title onto
    // two lines for the whole wait. `icon: null` drops the toast's own spinner, since the status line
    // brings the animated AI mark.
    const loadingToastId = toast.loading(
      <AiStatusLine
        isActive
        messages={[
          t("workspace.surveys.summary.ai_status_reading_survey"),
          t("workspace.surveys.summary.ai_status_drafting_answers"),
          t("workspace.surveys.summary.ai_status_saving_responses"),
        ]}
      />,
      { icon: null }
    );
    // Reusing the id turns the loading toast into the result in place. `icon: undefined` is deliberate:
    // an update merges over the loading toast, so without it the `icon: null` above would carry over
    // and the result would render without its check or cross.
    const resultToastOptions = { id: loadingToastId, icon: undefined };
    try {
      const result = await generateExampleResponses(survey.id);
      toast.success(
        t("workspace.surveys.summary.example_responses_generated_successfully", {
          count: result.createdCount,
        }),
        resultToastOptions
      );
      router.refresh();
    } catch (error) {
      toast.error(
        getV3ApiErrorMessage(error, t("workspace.surveys.summary.example_responses_generation_failed")),
        resultToastOptions
      );
    } finally {
      setIsGeneratingExamples(false);
    }
  };

  const exampleResponsesTooltip = (() => {
    if (isGeneratingExamples) {
      return t("workspace.surveys.summary.generating_example_responses");
    }
    if (aiUnavailableReason !== null) {
      return getAIUnavailableMessage(aiUnavailableReason, t);
    }
    if (responseCount > 0) {
      return t("workspace.surveys.summary.generate_example_responses_disabled_has_responses");
    }
    return t("workspace.surveys.summary.generate_example_responses");
  })();

  const iconActions = [
    {
      icon: RefreshCcwIcon,
      tooltip: t("common.refresh"),
      onClick: async () => {
        if (isRefreshing) return;
        setIsRefreshing(true);
        try {
          await refreshAnalysisData();
          toast.success(t("common.data_refreshed_successfully"));
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : t("common.something_went_wrong");
          toast.error(errorMessage);
        } finally {
          setIsRefreshing(false);
        }
      },
      disabled: isRefreshing,
      isVisible: true,
    },
    {
      icon: BellRing,
      tooltip: t("workspace.surveys.summary.configure_alerts"),
      onClick: () => router.push(`/account/settings/notifications`),
      isVisible: !isReadOnly && !survey.archivedAt,
    },
    {
      icon: LinkIcon,
      tooltip: t("common.copy_link"),
      onClick: handleCopySurveyLink,
      disabledReason: surveyLinkUnavailableReason,
      isVisible: survey.type === "link" && !survey.archivedAt && survey.status !== "draft",
    },
    {
      icon: Eye,
      tooltip: t("common.preview"),
      onClick: () => setIsPreviewDialogOpen(true),
      isVisible: true,
    },
    {
      icon: AiGlyph,
      // The one AI action in a bar of neutral tools, so it carries the kit's colour rather than
      // sitting in the toolbar as another grey icon.
      iconClassName: "text-ai-dark",
      tooltip: exampleResponsesTooltip,
      onClick: handleGenerateExampleResponses,
      disabled: isGeneratingExamples || aiUnavailableReason !== null || responseCount > 0,
      isVisible: !isReadOnly && !survey.archivedAt,
    },
    {
      icon: ListRestart,
      tooltip: t("workspace.surveys.summary.reset_survey"),
      onClick: () => setIsResetModalOpen(true),
      isVisible: canManage && !survey.archivedAt,
    },
    {
      icon: SquarePenIcon,
      tooltip: t("common.edit"),
      onClick: () => {
        if (responseCount > 0) {
          setIsCautionDialogOpen(true);
        } else {
          openSurveyEditor({ workspaceId: workspace.id, surveyId: survey.id });
        }
      },
      // Archived surveys are read-only; editing is blocked server-side, so hide the entry point too.
      isVisible: !isReadOnly && !survey.archivedAt,
    },
  ];

  return (
    <div className="ms-auto hidden max-w-full flex-wrap items-center justify-end gap-1.5 sm:flex">
      {!isReadOnly && (appSetupCompleted || survey.type === "link") && survey.status !== "draft" && (
        <SurveyStatusAction />
      )}

      <IconBar actions={iconActions} />
      <PreviewSurveyDialog
        open={isPreviewDialogOpen}
        setOpen={setIsPreviewDialogOpen}
        survey={survey}
        isReadOnly={isReadOnly}
      />
      {/* A link survey is distributed from its Distributions tab; an app survey, which has none, shows how
          it reaches people. */}
      {!survey.archivedAt && survey.type === "link" && !isOnDistributionsTab && (
        <Button asChild>
          <Link href={getDistributionsPath(workspace?.id ?? "", survey.id)}>
            {t("workspace.surveys.summary.share_survey")}
          </Link>
        </Button>
      )}
      {!survey.archivedAt && survey.type !== "link" && (
        <>
          <Button onClick={() => setIsAppSurveyDialogOpen(true)}>
            {t("workspace.surveys.summary.share_survey")}
          </Button>
          <AppSurveyDialog open={isAppSurveyDialogOpen} setOpen={setIsAppSurveyDialogOpen} />
        </>
      )}
      <SuccessMessage />

      {responseCount > 0 && (
        <EditPublicSurveyAlertDialog
          open={isCautionDialogOpen}
          setOpen={setIsCautionDialogOpen}
          isLoading={loading}
          primaryButtonAction={() => {
            setIsCautionDialogOpen(false);
            openSurveyEditor({ workspaceId: workspace.id, surveyId: survey.id });
          }}
          primaryButtonText={t("common.edit")}
          secondaryButtonAction={() => duplicateSurveyAndRoute(survey.id)}
          secondaryButtonText={t("workspace.surveys.edit.caution_edit_duplicate")}
        />
      )}

      <ConfirmationModal
        open={isResetModalOpen}
        setOpen={setIsResetModalOpen}
        title={t("workspace.surveys.summary.delete_all_existing_responses_and_displays")}
        body={t("workspace.surveys.summary.reset_survey_warning")}
        buttonText={t("workspace.surveys.summary.reset_survey")}
        onConfirm={handleResetSurvey}
        buttonVariant="destructive"
        buttonLoading={isResetting}
      />
    </div>
  );
};

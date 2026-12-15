"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TSurvey } from "@formbricks/types/surveys/types";
import { useSurvey } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/context/survey-context";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { SurveyStatusChangeDialog } from "@/modules/ee/creatives/components/survey-side/survey-status-change-dialog";
import { useSurveyStatusChangeWithCreatives } from "@/modules/ee/creatives/hooks/use-survey-linked-creatives";
import { saveSurvey } from "@/modules/survey/editor/lib/api-client";
import {
  SURVEY_STATUS_ACTION_ICONS,
  getSurveyStatusActionLabel,
  getSurveyStatusActions,
  getSurveyStatusToast,
} from "@/modules/survey/lib/status-change";
import { StatusActionButton } from "@/modules/ui/components/survey-status-indicator";

/**
 * The summary's status control: a button that names the change ("Pause survey", "Resume survey",
 * "Reopen survey"), with "Close survey" (or, on a closed survey, "Pause survey") behind its arrow. The
 * status itself is the badge beside the title.
 */
export const SurveyStatusAction = () => {
  const { survey, replaceSurvey } = useSurvey();
  const { t } = useTranslation();
  const router = useRouter();
  const [isSaving, setIsSaving] = useState(false);

  const handleStatusChange = async (status: TSurvey["status"]) => {
    const from = survey.status;
    let saved: TSurvey;
    setIsSaving(true);
    try {
      // `isSecondPublish` is the save's answer, not part of the survey: kept out of the shared survey, so
      // the next save from another tab does not send it back.
      const { isSecondPublish: _isSecondPublish, ...savedSurvey } = await saveSurvey({ ...survey, status });
      saved = savedSurvey;
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
      return;
    } finally {
      setIsSaving(false);
    }
    replaceSurvey(saved);

    const toastMessage = getSurveyStatusToast(from, saved, t);
    if (toastMessage) {
      toast.success(toastMessage);
    }

    router.refresh();
  };

  // Pausing, closing or resuming names the creatives that open the survey first.
  const statusChange = useSurveyStatusChangeWithCreatives({
    workspaceId: survey.workspaceId,
    surveyId: survey.id,
    currentStatus: survey.status,
    applyStatus: handleStatusChange,
  });

  // Archived surveys are read-only: the badge says Archived, and nothing can change.
  if (survey.archivedAt) return null;

  const actions = getSurveyStatusActions(survey.status).map(({ action, to }) => ({
    id: action,
    label: getSurveyStatusActionLabel(action, t),
    icon: SURVEY_STATUS_ACTION_ICONS[action],
    onSelect: () => {
      void statusChange.requestStatusChange(to);
    },
  }));

  return (
    <>
      <StatusActionButton actions={actions} loading={isSaving} />
      <SurveyStatusChangeDialog {...statusChange.dialog} />
    </>
  );
};

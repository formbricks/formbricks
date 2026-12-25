"use client";

import { ReactNode, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TResponse, TResponseWithQuotas } from "@formbricks/types/responses";
import { getNotShownElementIds } from "@formbricks/types/surveys/not-shown";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { TUser, TUserLocale } from "@formbricks/types/user";
import type { TOutcomeActions } from "@/modules/analysis/response-outcome/lib/outcome";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { useInProgressWarning } from "@/modules/finish-later/hooks/use-in-progress-warning";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { Alert, AlertTitle } from "@/modules/ui/components/alert";
import { DecrementQuotasCheckbox } from "@/modules/ui/components/decrement-quotas-checkbox";
import { DeleteDialog } from "@/modules/ui/components/delete-dialog";
import { ResponseTagsWrapper } from "./components/ResponseTagsWrapper";
import { SingleResponseCardBody } from "./components/SingleResponseCardBody";
import { SingleResponseCardHeader } from "./components/SingleResponseCardHeader";
import { deleteResponse, getResponseCard } from "./lib/api-client";
import { getResponseCardRows, hasEndedBeforeFirstQuestion } from "./lib/card-rows";

export interface SingleResponseCardHeaderRenderProps {
  onDeleteClick: () => void;
}

interface SingleResponseCardProps {
  survey: TSurvey;
  response: TResponseWithQuotas;
  user?: TUser;
  environmentTags: Pick<TTag, "id" | "name">[];
  updateResponse?: (responseId: string, responses: TResponse) => void;
  updateResponseList?: (responseIds: string[]) => void;
  isReadOnly: boolean;
  setSelectedResponseId?: (responseId: string | null) => void;
  locale: TUserLocale;
  renderHeader?: (props: SingleResponseCardHeaderRenderProps) => ReactNode;
  /** Set where the card can mark and restore Low quality (the responses page); omitted elsewhere. */
  outcomeActions?: TOutcomeActions;
}

export const SingleResponseCard = ({
  survey,
  response,
  user,
  environmentTags,
  updateResponse,
  updateResponseList,
  isReadOnly,
  setSelectedResponseId,
  locale,
  renderHeader,
  outcomeActions,
}: Readonly<SingleResponseCardProps>) => {
  const hasQuotas = (response?.quotas && response.quotas.length > 0) ?? false;
  const [decrementQuotas, setDecrementQuotas] = useState(hasQuotas);
  const { t } = useTranslation();
  const workspaceId = survey.workspaceId;
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const deleteWarning = useInProgressWarning({
    surveyId: survey.id,
    responseIds: [response.id],
    isOpen: deleteDialogOpen,
  });

  // What each question shows: an answer, a skipped or aborted run, or Not shown (ENG-6936). A
  // response that ended before the first question never showed the welcome card either (ENG-7030).
  const { rows, endedBeforeFirstQuestion } = useMemo(() => {
    const elements = getElementsFromBlocks(survey.blocks);
    const responseEndedBeforeFirstQuestion = hasEndedBeforeFirstQuestion({
      elements,
      data: response.data,
      ttc: response.ttc,
      finished: response.finished,
    });
    return {
      endedBeforeFirstQuestion: responseEndedBeforeFirstQuestion,
      rows: getResponseCardRows({
        elements,
        data: response.data,
        finished: response.finished,
        notShownElementIds: getNotShownElementIds(response.notShown, survey.blocks),
        endedBeforeFirstQuestion: responseEndedBeforeFirstQuestion,
      }),
    };
  }, [response.finished, response.data, response.ttc, response.notShown, survey.blocks]);

  const handleDeleteResponse = async () => {
    setIsDeleting(true);
    try {
      if (isReadOnly) {
        throw new Error(t("common.not_authorized"));
      }
      await deleteResponse(response.id, { decrementQuotas });
      updateResponseList?.([response.id]);
      if (setSelectedResponseId) setSelectedResponseId(null);
      toast.success(t("workspace.surveys.responses.response_deleted_successfully"));
      setDeleteDialogOpen(false);
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    } finally {
      setIsDeleting(false);
    }
  };

  const updateFetchedResponses = async () => {
    let updatedResponse: TResponseWithQuotas;
    try {
      updatedResponse = await getResponseCard(response.id);
    } catch {
      // The tag change itself went through; the card keeps what it shows until the next read.
      return;
    }
    updateResponse?.(response.id, updatedResponse);
  };

  return (
    <div className="group relative">
      <div className="relative z-20 rounded-xl border border-slate-200 bg-white shadow-xs transition-all">
        {renderHeader ? (
          renderHeader({
            onDeleteClick: () => setDeleteDialogOpen(true),
          })
        ) : (
          <SingleResponseCardHeader
            pageType="response"
            response={response}
            survey={survey}
            user={user}
            isReadOnly={isReadOnly}
            setDeleteDialogOpen={setDeleteDialogOpen}
            locale={locale}
            outcomeActions={outcomeActions}
          />
        )}

        <SingleResponseCardBody
          survey={survey}
          response={response}
          rows={rows}
          endedBeforeFirstQuestion={endedBeforeFirstQuestion}
          locale={locale}
        />

        <ResponseTagsWrapper
          key={response.id}
          workspaceId={workspaceId}
          responseId={response.id}
          tags={response.tags.map((tag) => ({ tagId: tag.id, tagName: tag.name }))}
          environmentTags={environmentTags}
          updateFetchedResponses={updateFetchedResponses}
          isReadOnly={isReadOnly}
          response={response}
          locale={locale}
        />

        <DeleteDialog
          open={deleteDialogOpen}
          setOpen={setDeleteDialogOpen}
          deleteWhat={t("common.mid_sentence.response")}
          onDelete={handleDeleteResponse}
          isDeleting={isDeleting}
          disabled={deleteWarning.isChecking}
          text={t("workspace.surveys.responses.delete_response_confirmation")}>
          {/* ADR 0078: the invite goes with its response, so its link stops working. */}
          {response.inviteId && (
            <p className="mt-2">{t("workspace.surveys.responses.delete_response_invite_notice")}</p>
          )}
          {deleteWarning.text && (
            <Alert variant="warning" alertRole="status" className="mt-2">
              <AlertTitle>{deleteWarning.text}</AlertTitle>
            </Alert>
          )}
          {hasQuotas && (
            <DecrementQuotasCheckbox
              title={t("workspace.surveys.responses.delete_response_quotas")}
              checked={decrementQuotas}
              onCheckedChange={setDecrementQuotas}
            />
          )}
        </DeleteDialog>
      </div>
    </div>
  );
};

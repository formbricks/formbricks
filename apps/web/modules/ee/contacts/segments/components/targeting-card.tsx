"use client";

import { AlertCircle, ChevronDownIcon, ChevronUpIcon, LockIcon, PencilIcon, UsersIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import React, { useEffect, useId, useState } from "react";
import toast from "react-hot-toast";
import { Trans, useTranslation } from "react-i18next";
import { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import type {
  TBaseFilter,
  TSegment,
  TSegmentCreateInput,
  TSegmentUpdateInput,
} from "@formbricks/types/segment";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { useWorkspace } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { cn } from "@/lib/cn";
import { structuredClone } from "@/lib/pollyfills/structuredClone";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import {
  attachSurveySegment,
  copySegment,
  createSegment,
  resetSurveySegment,
  updateSegment,
} from "@/modules/ee/contacts/segments/lib/api-client";
import { hasLockedSurveyInteractionRule } from "@/modules/ee/contacts/segments/lib/survey-interaction-rule";
import { useSettingsCardIssues, useSettingsCardOpen } from "@/modules/survey/editor/hooks/use-settings-card";
import { getTargetingSummary } from "@/modules/survey/editor/lib/settings-cards";
import {
  type TSharedSegmentEdit,
  keepSharedSegmentEditFor,
  startSharedSegmentEdit,
} from "@/modules/survey/editor/lib/shared-segment-edit";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { AlertDialog } from "@/modules/ui/components/alert-dialog";
import { Button } from "@/modules/ui/components/button";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { LoadSegmentModal } from "@/modules/ui/components/load-segment-modal";
import { SaveAsNewSegmentModal } from "@/modules/ui/components/save-as-new-segment-modal";
import { SegmentTitle } from "@/modules/ui/components/segment-title";
import { TargetingIndicator } from "@/modules/ui/components/targeting-indicator";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useSegmentDetail } from "../hooks/use-segment-to-edit";
import { AddFilterModal } from "./add-filter-modal";
import { SegmentCopyButton } from "./segment-copy-button";
import { SegmentEditor } from "./segment-editor";

interface TargetingCardProps {
  readonly localSurvey: TSurvey;
  readonly setLocalSurvey: React.Dispatch<React.SetStateAction<TSurvey>>;
  readonly contactAttributeKeys: TContactAttributeKey[];
  readonly segments: TSegment[];
  readonly initialSegment?: TSegment;
  /**
   * The survey's segment when it is from another contact directory than the workspace's (decision 4). Its
   * filters match nobody the workspace can identify, so the card asks for new targeting while it is loaded.
   */
  readonly otherDirectorySegmentId?: string | null;
  /**
   * The shared-segment edit open in this card (ENG-6957). A survey save does not write a shared segment,
   * so the editor stops Save and Publish while it holds unsaved filters, until Save or Cancel.
   */
  readonly sharedSegmentEdit: TSharedSegmentEdit | null;
  readonly setSharedSegmentEdit: React.Dispatch<React.SetStateAction<TSharedSegmentEdit | null>>;
}

/**
 * The card's open state: the shared Settings card behaviour (a refused publish over its filters opens it, a
 * link survey, which cannot target, folds it), and a segment with filters opens it.
 */
const useTargetingCardOpen = (segment: TSegment | null, surveyType: TSurvey["type"], hasIssue: boolean) => {
  const [open, setOpen] = useSettingsCardOpen(false, hasIssue, surveyType);

  const [seenSegment, setSeenSegment] = useState<TSegment | null | undefined>(undefined);
  if (segment !== seenSegment) {
    setSeenSegment(segment);
    if (segment && segment.filters.length > 0) setOpen(true);
  }

  return [open, setOpen] as const;
};

// The survey's own private segment is edited with the survey. Shared segments need the same
// fresh permission check as the Segments page, including after Load and undo.
const useTargetingSegmentAccess = (
  survey: TSurvey,
  segment: TSegment | null,
  otherDirectorySegmentId: string | null
) => {
  const sharedSegmentId =
    survey.type === "app" && segment && !segment.isPrivate && segment.id !== otherDirectorySegmentId
      ? segment.id
      : undefined;
  const { data, error } = useSegmentDetail(survey.workspaceId, sharedSegmentId);
  return {
    canEdit: segment?.isPrivate ? true : data?.canEdit,
    canCopy: data?.canCopy,
    isSegmentUsedInOtherSurveys: (segment?.surveys.length ?? 0) > 1,
    readError: data ? null : error,
    isOtherDirectorySegment: segment?.id === otherDirectorySegmentId && segment.filters.length > 0,
  };
};

export function TargetingCard({
  localSurvey,
  setLocalSurvey,
  contactAttributeKeys,
  segments,
  initialSegment,
  otherDirectorySegmentId = null,
  sharedSegmentEdit,
  setSharedSegmentEdit,
}: TargetingCardProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const { workspace } = useWorkspace();
  const workspaceBasePath = `/workspaces/${workspace?.id}`;
  const [segment, setSegment] = useState<TSegment | null>(localSurvey.segment);
  const hasLockedRule = hasLockedSurveyInteractionRule(segment?.filters ?? []);
  const saveAsNewLockedHintId = useId();

  const [addFilterModalOpen, setAddFilterModalOpen] = useState(false);
  const [saveAsNewSegmentModalOpen, setSaveAsNewSegmentModalOpen] = useState(false);
  const [resetAllFiltersModalOpen, setResetAllFiltersModalOpen] = useState(false);
  const [loadSegmentModalOpen, setLoadSegmentModalOpen] = useState(false);
  // A shared-segment edit left open when the Settings tab unmounted the card opens again with it.
  const isReopeningSharedEdit =
    !!localSurvey.segment && sharedSegmentEdit?.segmentId === localSurvey.segment.id;
  const [isSegmentEditorOpen, setIsSegmentEditorOpen] = useState(
    Boolean(localSurvey.segment?.isPrivate) || isReopeningSharedEdit
  );
  const [segmentEditorViewOnly, setSegmentEditorViewOnly] = useState(!isReopeningSharedEdit);

  useEffect(() => {
    setLocalSurvey((localSurveyOld) => ({
      ...localSurveyOld,
      segment,
    }));
  }, [setLocalSurvey, segment]);

  // An edit of another segment ends once the survey is on a different one (Load, Clone, Reset).
  useEffect(() => {
    setSharedSegmentEdit((edit) => keepSharedSegmentEditFor(edit, segment?.id));
  }, [segment?.id, setSharedSegmentEdit]);

  const { canEdit, canCopy, isSegmentUsedInOtherSurveys, readError, isOtherDirectorySegment } =
    useTargetingSegmentAccess(localSurvey, segment, otherDirectorySegmentId);
  const showEditor = isSegmentEditorOpen && canEdit;

  const handleCloneSegment = async () => {
    if (!segment) return;

    try {
      setSegment(await copySegment(segment.id, localSurvey.id));
      router.refresh();
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
  };

  const hasIssue = useSettingsCardIssues("audience").length > 0;
  const [open, setOpen] = useTargetingCardOpen(segment, localSurvey.type, hasIssue);

  const handleAddFilterInGroup = (filter: TBaseFilter) => {
    const updatedSegment = structuredClone(segment);
    if (updatedSegment?.filters.length === 0) {
      updatedSegment.filters.push({
        ...filter,
        connector: null,
      });
    } else {
      updatedSegment?.filters.push(filter);
    }

    setSegment(updatedSegment);
  };

  /**
   * The dialogs below toast the message of what they catch, so a failure carries a readable one. A success
   * refreshes the route: `segments` (and so the editor's Cancel target) comes from the server render.
   */
  const withReadableMessage = async <T,>(request: () => Promise<T>): Promise<T> => {
    try {
      const result = await request();
      router.refresh();
      return result;
    } catch (error) {
      throw new Error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")), {
        cause: error,
      });
    }
  };

  const handleLoadNewSegment = (surveyId: string, segmentId: string): Promise<TSurvey> =>
    withReadableMessage(async () => ({
      ...localSurvey,
      segment: await attachSurveySegment(surveyId, segmentId),
    }));

  const handleSaveAsNewSegmentUpdate = (segmentId: string, data: TSegmentUpdateInput) =>
    withReadableMessage(() => updateSegment(segmentId, localSurvey.workspaceId, data));

  const handleSaveAsNewSegmentCreate = (data: TSegmentCreateInput) =>
    withReadableMessage(() => createSegment(data));

  const handleSaveSegment = async (data: TSegmentUpdateInput) => {
    try {
      if (!segment) throw new Error(t("workspace.segments.invalid_segment"));
      await updateSegment(segment.id, localSurvey.workspaceId, data);
      toast.success(t("workspace.segments.segment_saved_successfully"));
      // Cancel restores the segment from `segments`, which the server render owns: refresh it.
      router.refresh();

      setSharedSegmentEdit(null);
      setIsSegmentEditorOpen(false);
      setSegmentEditorViewOnly(true);
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("workspace.segments.error_saving_segment")));
    }
  };

  const handleResetAllFilters = async () => {
    try {
      return await resetSurveySegment(localSurvey.id);
    } catch {
      toast.error(t("workspace.segments.error_resetting_filters"));
    }
    return undefined;
  };

  if (localSurvey.type === "link") {
    return null; // Hide card completely
  }

  if (!segment) {
    throw new Error(t("workspace.segments.invalid_segment"));
  }

  // An open shared edit must still be discardable if a fresh permission check refuses Save.
  const renderCancelEdit = () =>
    isSegmentEditorOpen && !segment.isPrivate ? (
      <Button
        className="flex items-center gap-2"
        onClick={() => {
          setIsSegmentEditorOpen(false);
          setSegmentEditorViewOnly(true);

          // Back to the filters as stored when the edit opened or was last saved: `initialSegment`
          // is the page's copy, which an earlier Save leaves behind.
          if (sharedSegmentEdit?.segmentId === segment.id) {
            setSegment({ ...segment, filters: sharedSegmentEdit.savedFilters });
          } else if (initialSegment) {
            setSegment(initialSegment);
          }
          setSharedSegmentEdit(null);
        }}
        size="sm"
        variant="ghost">
        {t("common.cancel")}
      </Button>
    ) : null;

  const renderSegmentEditor = () => (
    <div className="flex w-full flex-col gap-2">
      <SegmentTitle
        description={localSurvey.segment?.description}
        isPrivate={segment?.isPrivate}
        title={localSurvey.segment?.title}
      />
      {Boolean(segment?.filters.length) && (
        <div className="w-full">
          <SegmentEditor
            contactAttributeKeys={contactAttributeKeys}
            group={segment.filters}
            key={segment.filters.length}
            segment={segment}
            segments={segments}
            setSegment={setSegment}
          />
        </div>
      )}

      <div
        className={cn(
          "mt-3 flex items-center gap-2",
          segment?.isPrivate && !segment.filters.length && "mt-0"
        )}>
        <Button
          onClick={() => {
            setAddFilterModalOpen(true);
          }}
          size="sm"
          variant="secondary">
          {t("common.add_filter")}
        </Button>

        {!segment.isPrivate ? (
          <Button
            onClick={() => {
              void handleSaveSegment({ filters: segment?.filters ?? [] });
            }}
            size="sm"
            variant="secondary">
            {t("common.save")}
          </Button>
        ) : null}

        {renderCancelEdit()}
      </div>

      <AddFilterModal
        contactAttributeKeys={contactAttributeKeys}
        onAddFilter={(filter) => {
          handleAddFilterInGroup(filter);
        }}
        open={addFilterModalOpen}
        segments={segments}
        setOpen={setAddFilterModalOpen}
      />
      {Boolean(segment) && (
        <SaveAsNewSegmentModal
          localSurvey={localSurvey}
          onCreateSegment={handleSaveAsNewSegmentCreate}
          onUpdateSegment={handleSaveAsNewSegmentUpdate}
          open={saveAsNewSegmentModalOpen}
          segment={segment}
          setIsSegmentEditorOpen={setIsSegmentEditorOpen}
          setOpen={setSaveAsNewSegmentModalOpen}
          setSegment={setSegment}
        />
      )}
    </div>
  );

  const renderSegmentSummary = () => (
    <div className="flex flex-col gap-2 rounded-lg">
      <SegmentTitle
        description={localSurvey.segment?.description}
        isPrivate={segment?.isPrivate}
        title={localSurvey.segment?.title}
      />

      {segmentEditorViewOnly && segment ? (
        <div className="opacity-60">
          <SegmentEditor
            contactAttributeKeys={contactAttributeKeys}
            group={segment.filters}
            key={segment.filters.length}
            segment={segment}
            segments={segments}
            setSegment={setSegment}
            viewOnly={segmentEditorViewOnly}
          />
        </div>
      ) : null}

      <div className="mt-3 flex items-center gap-3">
        <Button
          onClick={() => {
            setSegmentEditorViewOnly(!segmentEditorViewOnly);
          }}
          size="sm"
          variant="secondary">
          {segmentEditorViewOnly
            ? t("workspace.segments.hide_filters")
            : t("workspace.segments.view_filters")}
          {segmentEditorViewOnly ? (
            <ChevronUpIcon className="ml-2 size-3" />
          ) : (
            <ChevronDownIcon className="ml-2 size-3" />
          )}
        </Button>

        {!isSegmentEditorOpen &&
        canCopy !== undefined &&
        (canEdit === false || isSegmentUsedInOtherSurveys) ? (
          <SegmentCopyButton
            canCopy={canCopy}
            segment={segment}
            onCopy={() => void handleCloneSegment()}
            label={canEdit === false ? t("common.copy") : t("workspace.segments.clone_and_edit_segment")}
          />
        ) : null}
        {canEdit && !isSegmentUsedInOtherSurveys && (
          <Button
            onClick={() => {
              setIsSegmentEditorOpen(true);
              setSegmentEditorViewOnly(false);
              setSharedSegmentEdit((edit) => startSharedSegmentEdit(edit, segment));
            }}
            size="sm"
            variant="secondary">
            {t("workspace.segments.edit_segment")}
            <PencilIcon className="ml-2 size-3" />
          </Button>
        )}
        {renderCancelEdit()}
      </div>
      {canEdit === false && (
        <p className="text-sm text-slate-600">{t("workspace.segments.segment_targets_unwritable_surveys")}</p>
      )}
      {readError && (
        <Alert variant="error">
          <AlertDescription>
            {getV3ApiErrorMessage(readError, t("common.something_went_wrong_please_try_again"))}
          </AlertDescription>
        </Alert>
      )}
      {canEdit && isSegmentUsedInOtherSurveys ? (
        <p className="mt-1 flex items-center text-xs text-slate-500">
          <AlertCircle className="mr-1 inline size-3" />
          <Trans
            i18nKey="workspace.segments.segment_used_in_other_surveys_make_changes_here"
            components={{
              segmentsLink: (
                <Link className="ml-1 underline" href={`${workspaceBasePath}/segments`} target="_blank" />
              ),
            }}
          />
        </p>
      ) : null}
    </div>
  );

  let attention: "error" | "warning" | undefined;
  if (hasIssue) attention = "error";
  else if (isOtherDirectorySegment) attention = "warning";

  const getSummary = () => {
    const summary = getTargetingSummary(segment);
    if (summary.kind === "segment") return summary.title;
    if (summary.kind === "filters")
      return t("workspace.surveys.edit.card_summary.filters", { count: summary.count });
    return t("workspace.surveys.edit.card_summary.everyone");
  };

  return (
    <EditorPanel
      title={t("workspace.segments.target_audience")}
      icon={UsersIcon}
      open={open}
      onOpenChange={setOpen}
      summary={getSummary()}
      attention={attention}
      description={t("workspace.segments.pre_segment_users")}>
      <div className="flex flex-col gap-5">
        {isOtherDirectorySegment && (
          <Alert variant="warning" alertRole="status">
            <AlertDescription>
              {t("workspace.segments.segment_from_another_contact_directory")}
            </AlertDescription>
          </Alert>
        )}
        <TargetingIndicator segment={segment} />

        <div className="filter-scrollbar flex flex-col gap-4 overflow-auto rounded-lg border border-slate-300 bg-slate-50 p-4">
          <LoadSegmentModal
            currentSegment={segment}
            onSegmentLoad={handleLoadNewSegment}
            open={loadSegmentModalOpen}
            segments={segments}
            setIsSegmentEditorOpen={setIsSegmentEditorOpen}
            setOpen={setLoadSegmentModalOpen}
            setSegment={setSegment}
            surveyId={localSurvey.id}
          />

          {showEditor ? renderSegmentEditor() : renderSegmentSummary()}
        </div>

        <div className="flex gap-3">
          <Button
            onClick={() => {
              setLoadSegmentModalOpen(true);
            }}
            size="sm"
            variant="secondary">
            {t("workspace.segments.load_segment")}
          </Button>

          {!segment?.isPrivate && Boolean(segment?.filters.length) && (
            <Button
              onClick={() => {
                setResetAllFiltersModalOpen(true);
              }}
              size="sm"
              variant="secondary">
              {t("workspace.segments.reset_all_filters")}
            </Button>
          )}

          {showEditor && Boolean(segment?.filters.length) ? (
            // ENG-7539: a locked rule would lose the surveys the viewer can't see in a new segment.
            <TooltipRenderer
              shouldRender={hasLockedRule}
              tooltipContent={t("workspace.segments.save_as_new_segment_locked_hint")}>
              <Button
                className="flex items-center gap-2"
                // aria-disabled, not disabled: the button keeps its focus, so keyboard users reach the reason.
                aria-disabled={hasLockedRule || undefined}
                aria-describedby={hasLockedRule ? saveAsNewLockedHintId : undefined}
                onClick={() => {
                  if (hasLockedRule) return;
                  setSaveAsNewSegmentModalOpen(true);
                }}
                size="sm"
                variant="secondary">
                {hasLockedRule ? <LockIcon className="size-4" aria-hidden="true" /> : null}
                {t("workspace.segments.save_as_new_segment")}
              </Button>
              {hasLockedRule ? (
                <span id={saveAsNewLockedHintId} className="sr-only">
                  {t("workspace.segments.save_as_new_segment_locked_hint")}
                </span>
              ) : null}
            </TooltipRenderer>
          ) : null}

          <AlertDialog
            confirmBtnLabel={t("workspace.segments.remove_all_filters")}
            declineBtnLabel={t("common.cancel")}
            headerText={t("workspace.segments.remove_all_filters_question")}
            mainText={t("workspace.segments.this_action_resets_all_filters_in_this_survey")}
            onConfirm={async () => {
              const resetSegment = await handleResetAllFilters();
              if (resetSegment) {
                toast.success(t("workspace.segments.filters_reset_successfully"));

                setSegment(resetSegment);
                setResetAllFiltersModalOpen(false);

                router.refresh();
              }
            }}
            onDecline={() => {
              setResetAllFiltersModalOpen(false);
            }}
            open={resetAllFiltersModalOpen}
            setOpen={setResetAllFiltersModalOpen}
          />
        </div>
      </div>

      <div className="-mx-5 -mb-5 overflow-hidden rounded-b-xl">
        <Alert className="flex items-center rounded-none bg-slate-50" alertRole="status">
          <AlertDescription className="ml-2">
            <span className="mr-1 text-slate-600">
              <Trans
                i18nKey="workspace.segments.user_targeting_only_available_when_identifying_users"
                components={{
                  docsLink: (
                    <Link
                      href="https://formbricks.com/docs/app-surveys/user-identification"
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                    />
                  ),
                }}
              />
            </span>
          </AlertDescription>
        </Alert>
      </div>
    </EditorPanel>
  );
}

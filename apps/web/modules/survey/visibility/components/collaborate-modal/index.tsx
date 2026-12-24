"use client";

import { ArrowUpRightIcon } from "lucide-react";
import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TSurveyVisibility } from "@formbricks/types/surveys/types";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import type { surveyKeys } from "@/modules/survey/list/lib/query";
import { RestrictConfirmationDialog } from "@/modules/survey/visibility/components/restrict-confirmation-dialog";
import { VisibilityBlockersAlert } from "@/modules/survey/visibility/components/visibility-blockers-alert";
import { useSuggestedCollaborators } from "@/modules/survey/visibility/hooks/use-suggested-collaborators";
import { useSurveyVisibility } from "@/modules/survey/visibility/hooks/use-survey-visibility";
import { useUpdateSurveyVisibility } from "@/modules/survey/visibility/hooks/use-update-survey-visibility";
import {
  canSaveVisibility,
  getDisplayedVisibility,
  getRestrictedAuthor,
  getVisibilityErrorReaction,
  needsRestrictConfirmation,
  showBlockersInCollaborate,
} from "@/modules/survey/visibility/lib/collaborate";
import {
  addCollaborator,
  buildVisibilityChange,
  getInitialCollaborators,
  getRefusedCollaborators,
  haveCollaboratorsChanged,
  removeCollaborator,
  setCollaboratorPermission,
} from "@/modules/survey/visibility/lib/collaborators";
import { SURVEY_VISIBILITY_DOCS_URL } from "@/modules/survey/visibility/lib/constants";
import type {
  TSurveyCollaborator,
  TSurveyCollaboratorCandidate,
  TSurveyVisibilityChange,
} from "@/modules/survey/visibility/types";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { FieldError } from "@/modules/ui/components/field-error";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { AccessList } from "./components/access-list";
import { CollaboratorPicker } from "./components/collaborator-picker";
import { VisibilityChoice } from "./components/visibility-choice";

interface CollaborateModalProps {
  open: boolean;
  setOpen: (open: boolean) => void;
  surveyId: string;
  /** The survey list's query, patched optimistically. The editor passes none. */
  listQueryKey?: ReturnType<typeof surveyKeys.list>;
  /**
   * A change was stored, in effect or pending. The caller re-reads the effective visibility from the
   * server — a pending change keeps reading as restricted until it settles.
   */
  onVisibilityChanged?: () => void;
  /** The feature turned out to be off for this organization: hide every visibility control. */
  onVisibilityNotEnabled: () => void;
  /**
   * Set while the dialog asks who can see a draft that is about to go live: the owner's teams start on the
   * list, and the primary button saves the answer, then activates. Nothing is activated if the save fails.
   */
  activation?: Readonly<{ isScheduling: boolean; isActivating: boolean; onActivate: () => Promise<void> }>;
}

/** The list being edited, and the version of the survey's access it was started from. */
type TCollaboratorsDraft = Readonly<{ collaborators: TSurveyCollaborator[]; version: number }>;

/** Collaborate: whether the survey is Restricted or visible to the workspace, and who a Restricted one is shared with. */
export const CollaborateModal = ({
  open,
  setOpen,
  surveyId,
  listQueryKey,
  onVisibilityChanged,
  onVisibilityNotEnabled,
  activation,
}: Readonly<CollaborateModalProps>) => {
  const { t, i18n } = useTranslation();
  const isActivation = activation !== undefined;
  const pickerId = `collaborator-picker-${surveyId}`;
  const visibilityQuery = useSurveyVisibility({ surveyId, enabled: open });
  const suggestedQuery = useSuggestedCollaborators({ surveyId, enabled: open && isActivation });
  const updateVisibility = useUpdateSurveyVisibility({ listQueryKey });
  // `null` until the user changes something: the dialog then shows the current state.
  const [picked, setPicked] = useState<TSurveyVisibility | null>(null);
  const [draft, setDraft] = useState<TCollaboratorsDraft | null>(null);
  // In the picker, not added yet: not part of `draft`, so saving would lose it without a word.
  const [pickedCandidate, setPickedCandidate] = useState<TSurveyCollaboratorCandidate | null>(null);
  const [isAddMissing, setIsAddMissing] = useState(false);
  const [isRestrictDialogOpen, setIsRestrictDialogOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  // The suggestions decide what the list starts with, so nothing shows before they are in.
  const isLoadingSuggestions = isActivation && suggestedQuery.isFetching;
  const state = isLoadingSuggestions ? undefined : visibilityQuery.data;
  const current = state ? getDisplayedVisibility(state) : null;
  const selected = picked ?? current;
  const author = getRestrictedAuthor(state?.callerIsOwner ?? false, state?.owner?.name ?? null);
  const allowedTargets = state?.allowedTargets ?? [];
  const collaborators =
    draft?.collaborators ??
    getInitialCollaborators(state?.collaborators ?? [], isActivation ? suggestedQuery.data : undefined);
  const hasCollaboratorChanges = haveCollaboratorsChanged(state?.collaborators ?? [], collaborators);
  const canSave = canSaveVisibility({
    current,
    selected,
    allowedTargets,
    // The list isn't on screen while the survey is visible to the workspace.
    hasCollaboratorChanges: hasCollaboratorChanges && selected === "restricted",
  });
  // Without them the list would look as if the owner had no team. Editing it by hand is an answer too.
  const isMissingSuggestions =
    isActivation && suggestedQuery.isError && selected === "restricted" && draft === null;
  const canActivate = selected !== null && (selected === current || canSave) && !isMissingSuggestions;
  const isSaving = updateVisibility.isPending || (activation?.isActivating ?? false);
  const loadErrorReaction = visibilityQuery.isError
    ? getVisibilityErrorReaction(visibilityQuery.error)
    : null;

  useEffect(() => {
    if (open && loadErrorReaction === "hide_controls") {
      setOpen(false);
      onVisibilityNotEnabled();
    }
  }, [open, loadErrorReaction, onVisibilityNotEnabled, setOpen]);

  const pickCandidate = (candidate: TSurveyCollaboratorCandidate | null) => {
    setPickedCandidate(candidate);
    setIsAddMissing(false);
  };

  const discardChanges = () => {
    setPicked(null);
    pickCandidate(null);
    setDraft(null);
    setAnnouncement("");
  };

  const handleOpenChange = (next: boolean) => {
    if (!next && isSaving) return;
    if (!next) discardChanges();
    setOpen(next);
  };

  const closeAll = () => {
    setIsRestrictDialogOpen(false);
    discardChanges();
    setOpen(false);
  };

  const editCollaborators = (next: TSurveyCollaborator[], message: string) => {
    if (!state) return;
    setDraft({ collaborators: next, version: draft?.version ?? state.version });
    setAnnouncement(message);
  };

  const dropRefusedCollaborators = (error: unknown): boolean => {
    const refused = error instanceof V3ApiError ? getRefusedCollaborators(error, collaborators) : [];
    if (!state || refused.length === 0) return false;
    const names = new Intl.ListFormat(i18n.resolvedLanguage ?? "en-US", { type: "conjunction" }).format(
      refused.map(({ name }) => name)
    );
    const message = t("workspace.surveys.visibility.collaborators_without_access", { names });
    const kept = refused.reduce(
      (list, collaborator) => removeCollaborator(list, collaborator),
      collaborators
    );
    editCollaborators(kept, message);
    setIsRestrictDialogOpen(false);
    toast.error(message);
    return true;
  };

  /** Whether the change is stored, in effect or not yet. Every other answer is told to the user here. */
  const storeChange = async (change: TSurveyVisibilityChange): Promise<boolean> => {
    try {
      await updateVisibility.mutateAsync({ surveyId, ...change });
      if (!isActivation) {
        toast.success(
          change.collaborators
            ? t("workspace.surveys.visibility.access_updated")
            : t("workspace.surveys.visibility.visibility_updated")
        );
      }
      return true;
    } catch (error) {
      const message = getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"));
      switch (getVisibilityErrorReaction(error)) {
        case "pending":
          // Stored, not in effect: the caller's re-read keeps the survey restricted until it settles.
          toast.success(t("workspace.surveys.visibility.visibility_update_pending"));
          return true;
        case "hide_controls":
          toast.error(message);
          closeAll();
          onVisibilityNotEnabled();
          return false;
        case "refetch_blockers":
          toast.error(message);
          await visibilityQuery.refetch();
          return false;
        case "reload":
          toast.error(t("workspace.surveys.visibility.access_changed_meanwhile"));
          setIsRestrictDialogOpen(false);
          discardChanges();
          await visibilityQuery.refetch();
          return false;
        case "drop_refused":
          if (!dropRefusedCollaborators(error)) toast.error(message);
          return false;
        default:
          toast.error(message);
          return false;
      }
    }
  };

  const save = async () => {
    if (!state) return;
    const version = draft?.version ?? state.version;
    const change = buildVisibilityChange({
      state,
      picked,
      collaborators,
      isListEdited: draft !== null,
      version,
      isActivation,
    });
    if (!(await storeChange(change))) return;
    onVisibilityChanged?.();
    closeAll();
    await activation?.onActivate();
  };

  const handleSave = () => {
    // The picker isn't on screen while the survey is visible to the workspace.
    if (pickedCandidate && selected === "restricted") {
      setIsAddMissing(true);
      return;
    }
    if (selected && needsRestrictConfirmation(current, selected)) {
      setIsRestrictDialogOpen(true);
      return;
    }
    void save();
  };

  const activateLabel = activation?.isScheduling
    ? t("workspace.surveys.edit.schedule_survey")
    : t("workspace.surveys.visibility.activate_survey");

  return (
    <>
      <Dialog open={open && !isRestrictDialogOpen} onOpenChange={handleOpenChange}>
        <DialogContent width="narrow">
          <DialogHeader>
            <DialogTitle>{t("common.collaborate")}</DialogTitle>
            <DialogDescription>{t("workspace.surveys.visibility.collaborate_description")}</DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4 px-1">
            <VisibilityChoice
              id={`survey-visibility-${surveyId}`}
              state={state}
              current={current}
              selected={selected}
              disabled={isSaving}
              onChange={setPicked}
            />

            {state && showBlockersInCollaborate({ selected, current, state }) && (
              <VisibilityBlockersAlert blockers={state.blockers} />
            )}
            {state?.pending && (
              <p className="text-xs text-slate-500">
                {t("workspace.surveys.visibility.visibility_update_pending")}
              </p>
            )}
            {loadErrorReaction !== null && loadErrorReaction !== "hide_controls" && (
              <FieldError
                message={getV3ApiErrorMessage(
                  visibilityQuery.error,
                  t("common.something_went_wrong_please_try_again")
                )}
              />
            )}
            {state && isMissingSuggestions && (
              <div className="flex items-center justify-between gap-2">
                <FieldError
                  message={getV3ApiErrorMessage(
                    suggestedQuery.error,
                    t("common.something_went_wrong_please_try_again")
                  )}
                />
                <Button size="sm" variant="secondary" onClick={() => void suggestedQuery.refetch()}>
                  {t("common.try_again")}
                </Button>
              </div>
            )}
            {!state && !visibilityQuery.isError && (
              <Skeleton className="h-36 w-full rounded-md bg-slate-200" />
            )}

            {state && selected === "restricted" && (
              // The save has the list as it was sent: an edit made meanwhile would be lost when it closes.
              // A fieldset grows with its content by default, so a long name would push the controls out of view.
              <fieldset disabled={isSaving} className="min-w-0 space-y-4">
                <CollaboratorPicker
                  id={pickerId}
                  surveyId={surveyId}
                  collaborators={collaborators}
                  picked={pickedCandidate}
                  onPick={pickCandidate}
                  isAddMissing={isAddMissing}
                  onAdd={(candidate, permission) =>
                    editCollaborators(
                      addCollaborator(collaborators, candidate, permission),
                      t("workspace.surveys.visibility.collaborator_added", { name: candidate.name })
                    )
                  }
                />
                <AccessList
                  id={`survey-access-${surveyId}`}
                  ownerName={state.owner?.name ?? null}
                  author={author}
                  collaborators={collaborators}
                  onChangePermission={(collaborator, permission) =>
                    editCollaborators(setCollaboratorPermission(collaborators, collaborator, permission), "")
                  }
                  onRemove={(collaborator) => {
                    editCollaborators(
                      removeCollaborator(collaborators, collaborator),
                      t("workspace.surveys.visibility.collaborator_removed", { name: collaborator.name })
                    );
                    // The button goes with its row: without this, the keyboard starts over at the dialog's top.
                    document.getElementById(pickerId)?.focus();
                  }}
                />
              </fieldset>
            )}
            {state && selected === "workspace" && (
              <Alert variant="info" alertRole="status">
                <AlertTitle>{t("workspace.surveys.visibility.workspace_alert_title")}</AlertTitle>
                <AlertDescription>
                  {t("workspace.surveys.visibility.workspace_alert_description")}
                </AlertDescription>
              </Alert>
            )}
            <output className="sr-only">{announcement}</output>
          </DialogBody>

          <DialogFooter className="sm:justify-between">
            <a
              href={SURVEY_VISIBILITY_DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 self-center text-sm text-slate-500 underline-offset-4 hover:text-slate-800 hover:underline">
              {t("common.learn_more")}
              <ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
            </a>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={isSaving} onClick={() => handleOpenChange(false)}>
                {isActivation ? t("common.cancel") : t("common.close")}
              </Button>
              <Button
                disabled={isActivation ? !canActivate : !canSave}
                loading={isSaving && !isRestrictDialogOpen}
                onClick={handleSave}>
                {isActivation ? activateLabel : t("common.save")}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RestrictConfirmationDialog
        open={open && isRestrictDialogOpen}
        setOpen={(next) => {
          // "Keep visible" is a decision, not a dismissal: drop the pending Restricted choice too.
          if (!next) setPicked(null);
          setIsRestrictDialogOpen(next);
        }}
        author={author}
        collaborators={collaborators}
        hasNewCollaborators={hasCollaboratorChanges}
        impact={state?.impact ?? null}
        blockers={state?.blockers ?? []}
        isSubmitting={updateVisibility.isPending}
        onConfirm={() => void save()}
      />
    </>
  );
};

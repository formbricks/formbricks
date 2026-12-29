"use client";

import { UploadIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useIsCreatingSurveyFromTemplate } from "@/modules/survey/components/template-list/hooks/use-create-survey-from-template";
import { ImportSurveyForm } from "@/modules/survey/import/components/import-survey-form";
import { useOpenSurveyEditor } from "@/modules/survey/lib/open-survey-editor";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/modules/ui/components/dialog";

type ImportSurveyDialogProps = {
  workspaceId: string;
  isAIAvailable: boolean;
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/**
 * Import survey: a Formbricks file, or with Formbricks AI a Qualtrics export or an Excel or CSV question
 * list (ENG-6852). The dialog shell around `ImportSurveyForm`, as Create with AI's; the New survey menu,
 * the templates page and Create with AI's import hint open the same one.
 */
export const ImportSurveyDialog = ({
  workspaceId,
  isAIAvailable,
  trigger,
  open,
  onOpenChange,
}: Readonly<ImportSurveyDialogProps>) => {
  const { t } = useTranslation();
  const isCreatingFromTemplate = useIsCreatingSurveyFromTemplate();
  const [internalOpen, setInternalOpen] = useState(false);
  const openSurveyEditor = useOpenSurveyEditor();
  const [isNavigating, setIsNavigating] = useState(false);
  const [hasUnsavedWork, setHasUnsavedWork] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isConfirmingDiscard, setIsConfirmingDiscard] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : internalOpen;

  // The confirmation has no Radix trigger. Keep editing returns to the control that opened it,
  // or the dialog itself if the import finished and replaced that control.
  useEffect(() => {
    if (isConfirmingDiscard || !returnFocusRef.current) return;
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (!isOpen) return;
    target.focus();
    if (!dialogRef.current?.contains(document.activeElement)) dialogRef.current?.focus();
  }, [isConfirmingDiscard, isOpen]);

  const commitOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) setInternalOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [isControlled, onOpenChange]
  );

  const setDialogOpen = (nextOpen: boolean) => {
    if (isNavigating && !nextOpen) return;

    // Closing throws away a running import or a draft nobody opened, so it asks first.
    if (!nextOpen && hasUnsavedWork) {
      const active = document.activeElement;
      returnFocusRef.current =
        active instanceof HTMLElement && dialogRef.current?.contains(active) ? active : dialogRef.current;
      setIsConfirmingDiscard(true);
      return;
    }

    commitOpenChange(nextOpen);
  };

  const handleSuccess = (surveyId: string) => {
    setIsNavigating(true);
    openSurveyEditor({ workspaceId, surveyId });
  };

  // Plain calls, not inside the ternary below: the translation scanner only sees `t("literal")`.
  const discardImportTitle = t("workspace.surveys.import.discard_import_title");
  const discardDraftTitle = t("workspace.surveys.import.discard_draft_title");
  const discardImportBody = t("workspace.surveys.import.discard_import_body");
  const discardDraftBody = t("workspace.surveys.import.discard_draft_body");

  return (
    <Dialog open={isOpen} onOpenChange={setDialogOpen}>
      {trigger ? (
        <DialogTrigger asChild disabled={isCreatingFromTemplate} className="disabled:opacity-60">
          {trigger}
        </DialogTrigger>
      ) : null}
      <DialogContent
        ref={dialogRef}
        width="default"
        className="overflow-hidden"
        // A stray click outside must not kill an import, but Escape still closes (with the confirm).
        disableCloseOnOutsideClick
        closeOnEscape>
        <DialogHeader>
          <UploadIcon aria-hidden="true" />
          <DialogTitle>{t("workspace.surveys.import.dialog_title")}</DialogTitle>
          <DialogDescription>
            {/* Without AI only a Formbricks file or a survey's Excel export can be read, as the drop zone says. AI turned off after
                the page loaded is the form's shared alert to explain. */}
            {isAIAvailable
              ? t("workspace.surveys.import.dialog_description")
              : t("workspace.surveys.import.dialog_description_without_ai")}
          </DialogDescription>
        </DialogHeader>

        {/* flex-initial, not flex-none: the body may shrink, so on a narrow screen a wrapped header
            plus the review's fixed height still fit the dialog, and the review pane scrolls instead. */}
        <DialogBody unconstrained className="-mx-1 -mt-1 flex min-h-0 flex-initial flex-col px-1 pt-1 pb-1">
          <ImportSurveyForm
            workspaceId={workspaceId}
            isAIAvailable={isAIAvailable}
            onSuccess={handleSuccess}
            onCancel={() => setDialogOpen(false)}
            renderFooter={(footer) => <DialogFooter>{footer}</DialogFooter>}
            isHostNavigating={isNavigating}
            onUnsavedWorkChange={setHasUnsavedWork}
            onImportingChange={setIsImporting}
          />
        </DialogBody>
      </DialogContent>

      <ConfirmationModal
        open={isConfirmingDiscard}
        setOpen={setIsConfirmingDiscard}
        title={isImporting ? discardImportTitle : discardDraftTitle}
        body={isImporting ? discardImportBody : discardDraftBody}
        buttonText={t("workspace.surveys.ai_create.discard")}
        buttonVariant="destructive"
        cancelButtonText={t("workspace.surveys.ai_create.keep_editing")}
        onConfirm={() => {
          setIsConfirmingDiscard(false);
          setHasUnsavedWork(false);
          commitOpenChange(false);
        }}
      />
    </Dialog>
  );
};

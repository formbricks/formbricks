"use client";

import { type ReactNode, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TUserLocale } from "@formbricks/types/user";
import type { TAIUnavailableReason } from "@/lib/ai/service";
import { CreateWithAIForm } from "@/modules/survey/components/template-list/components/create-with-ai-form";
import { useIsCreatingSurveyFromTemplate } from "@/modules/survey/components/template-list/hooks/use-create-survey-from-template";
import { ImportSurveyDialog } from "@/modules/survey/import/components/import-survey-dialog";
import { useOpenSurveyEditor } from "@/modules/survey/lib/open-survey-editor";
import { AiIcon } from "@/modules/ui/components/ai";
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

type CreateWithAIDialogProps = {
  workspaceId: string;
  language: TUserLocale;
  isAIAvailable: boolean;
  aiUnavailableReason?: TAIUnavailableReason;
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export const CreateWithAIDialog = ({
  workspaceId,
  language,
  isAIAvailable,
  aiUnavailableReason,
  trigger,
  open,
  onOpenChange,
}: Readonly<CreateWithAIDialogProps>) => {
  const { t } = useTranslation();
  const isCreatingFromTemplate = useIsCreatingSurveyFromTemplate();
  const [internalOpen, setInternalOpen] = useState(false);
  const openSurveyEditor = useOpenSurveyEditor();
  const [isNavigating, setIsNavigating] = useState(false);
  const [hasUnsavedWork, setHasUnsavedWork] = useState(false);
  const [isConfirmingDiscard, setIsConfirmingDiscard] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isImportDialogOpen, setIsImportDialogOpen] = useState(false);
  const promptInputRef = useRef<HTMLTextAreaElement>(null);

  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : internalOpen;

  const commitOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) {
        setInternalOpen(nextOpen);
      }

      onOpenChange?.(nextOpen);
    },
    [isControlled, onOpenChange]
  );

  const setDialogOpen = (nextOpen: boolean) => {
    if (isNavigating && !nextOpen) return;

    // Reloading the page already warns; closing the dialog throws away the same work, so it asks
    // too rather than silently discarding a generation the user waited for.
    if (!nextOpen && hasUnsavedWork) {
      setIsConfirmingDiscard(true);
      return;
    }

    commitOpenChange(nextOpen);
  };

  const handleSuccess = (surveyId: string) => {
    setIsNavigating(true);
    openSurveyEditor({ workspaceId, surveyId });
  };

  // A questionnaire the user already has is imported, not described: the hint swaps this dialog for the
  // Import one. Only offered before anything is generated, so it never discards a draft.
  const openImportInstead = () => {
    commitOpenChange(false);
    setIsImportDialogOpen(true);
  };

  const handleOpenAutoFocus = (event: Event) => {
    if (!isAIAvailable) return;

    event.preventDefault();
    globalThis.requestAnimationFrame(() => {
      promptInputRef.current?.focus();
    });
  };

  // Read as plain calls rather than inside the ternary below: the translation scanner only sees
  // `t("literal")`, so a key passed through a conditional expression reads as unused and is pruned.
  const discardGenerationTitle = t("workspace.surveys.ai_create.discard_generation_title");
  const discardDraftTitle = t("workspace.surveys.ai_create.discard_draft_title");
  const discardGenerationBody = t("workspace.surveys.ai_create.discard_generation_body");
  const discardDraftBody = t("workspace.surveys.ai_create.discard_draft_body");

  return (
    <Dialog open={isOpen} onOpenChange={setDialogOpen}>
      {trigger ? (
        <DialogTrigger asChild disabled={isCreatingFromTemplate} className="disabled:opacity-60">
          {trigger}
        </DialogTrigger>
      ) : null}
      <DialogContent
        // One width for every state. A centred modal that grows when you press Create is the most
        // obvious jank available, and the generating view needs the room.
        width="default"
        className="overflow-hidden"
        onOpenAutoFocus={handleOpenAutoFocus}
        // A stray click outside must not kill a twenty-second generation, but Escape should still
        // work — disableCloseOnOutsideClick swallows it unless closeOnEscape opts back in.
        disableCloseOnOutsideClick
        closeOnEscape>
        <DialogHeader>
          {/* DialogHeader colours its icon through [&>svg]:text-primary, an arbitrary variant that
              sorts after plain utilities and so beats the kit's own text-ai. The mark has to keep
              its colour here of all places, so assert it. */}
          <AiIcon aria-hidden="true" className="text-ai-dark!" />
          <DialogTitle>{t("workspace.surveys.ai_create.dialog_title")}</DialogTitle>
          <DialogDescription>{t("workspace.surveys.ai_create.dialog_description")}</DialogDescription>
        </DialogHeader>

        {/* The body sizes to its content, so the idle form carries no empty space beneath it. min-h-0
            lets it shrink to the dialog's 90dvh cap when a long draft streams in: the question list
            scrolls inside it and the footer stays in reach. */}
        <DialogBody unconstrained className="-mx-1 -mt-1 flex min-h-0 flex-col px-1 pt-1 pb-1">
          <CreateWithAIForm
            workspaceId={workspaceId}
            language={language}
            isAIAvailable={isAIAvailable}
            aiUnavailableReason={aiUnavailableReason}
            onSuccess={handleSuccess}
            promptInputRef={promptInputRef}
            showCancel
            isHostNavigating={isNavigating}
            onUnsavedWorkChange={(unsaved) => {
              setHasUnsavedWork(unsaved);
            }}
            onGeneratingChange={setIsGenerating}
            // Without AI the Import dialog takes Formbricks files only, none of the files the hint names.
            onImportInstead={isAIAvailable && !hasUnsavedWork ? openImportInstead : undefined}
            onCancel={() => setDialogOpen(false)}
            renderFooter={(footer) => <DialogFooter>{footer}</DialogFooter>}
          />
        </DialogBody>
      </DialogContent>

      <ImportSurveyDialog
        workspaceId={workspaceId}
        isAIAvailable={isAIAvailable}
        open={isImportDialogOpen}
        onOpenChange={setIsImportDialogOpen}
      />

      <ConfirmationModal
        open={isConfirmingDiscard}
        setOpen={setIsConfirmingDiscard}
        title={isGenerating ? discardGenerationTitle : discardDraftTitle}
        body={isGenerating ? discardGenerationBody : discardDraftBody}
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

"use client";

import { CircleAlert } from "lucide-react";
import React from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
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

interface SecondaryButtonProps {
  text: string;
  onAction: () => void;
  variant?: "destructive" | "default" | "secondary" | "ghost";
  loading?: boolean;
  disabled?: boolean;
}

interface ConfirmationModalProps {
  readonly trigger?: React.ReactElement;
  readonly dismissible?: boolean;
  readonly title: string;
  readonly wrapTitle?: boolean;
  readonly open: boolean;
  readonly setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly onConfirm: () => void;
  readonly description?: string;
  readonly body: React.ReactNode;
  readonly buttonText: string;
  readonly isButtonDisabled?: boolean;
  readonly buttonVariant?: "destructive" | "default";
  readonly buttonLoading?: boolean;
  readonly closeOnOutsideClick?: boolean;
  readonly hideCloseButton?: boolean;
  readonly cancelButtonText?: string;
  readonly onCancel?: () => void;
  readonly Icon?: React.ElementType;
  readonly secondaryButton?: SecondaryButtonProps;
}

export const ConfirmationModal = ({
  trigger,
  dismissible = true,
  title,
  wrapTitle = false,
  open,
  setOpen,
  onConfirm,
  description,
  body,
  buttonText,
  isButtonDisabled = false,
  // Red is for the confirm step of a delete only; a delete call site passes "destructive".
  buttonVariant = "default",
  buttonLoading = false,
  closeOnOutsideClick = true,
  hideCloseButton,
  cancelButtonText,
  onCancel,
  Icon,
  secondaryButton,
}: ConfirmationModalProps) => {
  const { t } = useTranslation();

  const handleMainButtonAction = () => {
    if (isButtonDisabled) return;
    onConfirm();
  };

  const handleSecondaryButtonAction = () => {
    if (secondaryButton?.disabled || !secondaryButton?.onAction) return;
    secondaryButton.onAction();
  };

  const handleCancelAction = () => {
    if (onCancel) {
      onCancel();
    }
    setOpen(false);
  };

  const renderSecondaryButton = () => (
    <Button
      loading={secondaryButton?.loading}
      disabled={secondaryButton?.disabled}
      variant={secondaryButton?.variant}
      onClick={handleSecondaryButtonAction}>
      {secondaryButton?.text}
    </Button>
  );

  const renderMainButton = () => (
    <Button
      loading={buttonLoading}
      disabled={isButtonDisabled}
      variant={buttonVariant}
      onClick={handleMainButtonAction}>
      {buttonText}
    </Button>
  );

  const renderCancelButton = () => (
    <Button variant="secondary" disabled={!dismissible} onClick={handleCancelAction}>
      {/* eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty label falls back to the default */}
      {cancelButtonText || t("common.cancel")}
    </Button>
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent
        hideCloseButton={!dismissible || hideCloseButton}
        disableCloseOnOutsideClick={!dismissible || !closeOnOutsideClick}
        className="max-w-[540px]">
        <DialogHeader className="flex justify-center gap-2">
          {Icon ? (
            <Icon className="size-4 text-slate-500" />
          ) : (
            <CircleAlert className="size-4 text-slate-500" />
          )}
          <div className="flex flex-col gap-1">
            <DialogTitle
              className={cn("w-full text-left", wrapTitle ? "pr-6 leading-snug wrap-anywhere" : "truncate")}>
              {title}
            </DialogTitle>
            <DialogDescription className="w-full text-left">
              <span className="whitespace-pre-wrap">
                {description ?? t("workspace.general.this_action_cannot_be_undone")}
              </span>
            </DialogDescription>
          </div>
        </DialogHeader>

        <DialogBody>
          {/* div (not p) so a ReactNode body with block-level children is valid markup */}
          <div className="whitespace-pre-line">{body}</div>
        </DialogBody>

        <DialogFooter>
          {secondaryButton ? (
            // Three-button layout when secondary action is present
            <div className="flex w-full justify-between">
              {renderCancelButton()}
              <div className="flex gap-2">
                {renderSecondaryButton()}
                {renderMainButton()}
              </div>
            </div>
          ) : (
            // Default two-button layout
            <>
              {renderCancelButton()}
              {renderMainButton()}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

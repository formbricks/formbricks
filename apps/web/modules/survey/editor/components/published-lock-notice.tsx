"use client";

import { LockIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import { InfoTooltipContent } from "@/modules/ui/components/info-tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { Tooltip, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";

export type TPublishedLockKind = "code" | "type" | "optionText" | "optionDelete";

/**
 * How long every explanation of the published lock waits before it opens, so it does not flash up while
 * the pointer merely passes over a locked control.
 */
export const LOCK_TOOLTIP_DELAY_MS = 500;

interface PublishedLockNoticeProps {
  kind: TPublishedLockKind;
  className?: string;
  /**
   * Only for an option text (ADR 0069): unlocks it once the editor confirms. Without it the lock only
   * explains itself.
   */
  onUnlock?: () => void;
}

/**
 * The lock icon of a field that cannot change once the survey is published. Hovering or focusing it
 * explains why, including that a scheduled survey locks when it is scheduled (ADR 0020). An option
 * text's lock also opens a confirmation that unlocks it (ADR 0069).
 */
export const PublishedLockNotice = ({ kind, className, onUnlock }: Readonly<PublishedLockNoticeProps>) => {
  const { t } = useTranslation();
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  const explanation = {
    code: t("workspace.surveys.edit.lock_explanation_code"),
    type: t("workspace.surveys.edit.lock_explanation_type"),
    optionText: t("workspace.surveys.edit.lock_explanation_option_text"),
    optionDelete: t("workspace.surveys.edit.lock_explanation_option_delete"),
  }[kind];

  // A lock that unlocks is a control like the option's other buttons, so it looks like one; a lock that
  // only explains itself stays a quiet icon.
  const lockButton = onUnlock ? (
    <Button
      type="button"
      variant="secondary"
      size="icon"
      aria-label={t("workspace.surveys.edit.locked_after_publishing")}
      data-testid={`published-lock-${kind}`}
      className={cn("shrink-0", className)}
      onClick={(event) => event.stopPropagation()}>
      <LockIcon aria-hidden="true" />
    </Button>
  ) : (
    <button
      type="button"
      aria-label={t("workspace.surveys.edit.locked_after_publishing")}
      data-testid={`published-lock-${kind}`}
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded text-slate-500 hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:outline-none",
        className
      )}
      onClick={(event) => event.stopPropagation()}>
      <LockIcon className="size-3.5" aria-hidden="true" />
    </button>
  );

  const explained = (trigger: ReactNode) => (
    <TooltipProvider delayDuration={LOCK_TOOLTIP_DELAY_MS}>
      <Tooltip>
        <TooltipTrigger asChild>{trigger}</TooltipTrigger>
        <InfoTooltipContent>
          <p className="mb-1 font-semibold">{t("workspace.surveys.edit.locked_after_publishing")}</p>
          <p>{explanation}</p>
        </InfoTooltipContent>
      </Tooltip>
    </TooltipProvider>
  );

  if (!onUnlock) return explained(lockButton);

  return (
    <Popover open={isConfirmOpen} onOpenChange={setIsConfirmOpen}>
      {explained(<PopoverTrigger asChild>{lockButton}</PopoverTrigger>)}
      <PopoverContent align="end" className="w-80 text-sm" onClick={(event) => event.stopPropagation()}>
        <p className="font-semibold text-slate-800">{t("workspace.surveys.edit.unlock_option_text_title")}</p>
        <p className="mt-1 text-slate-600">{t("workspace.surveys.edit.unlock_option_text_description")}</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => setIsConfirmOpen(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setIsConfirmOpen(false);
              onUnlock();
            }}>
            {t("workspace.surveys.edit.unlock_option_text")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
};

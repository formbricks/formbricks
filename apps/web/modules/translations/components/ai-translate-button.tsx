"use client";

import { Loader2Icon, LockIcon, SparklesIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getAIUnavailableMessage } from "@/lib/ai/availability";
import type { TAIUnavailableReason } from "@/lib/ai/service";
import { Button } from "@/modules/ui/components/button";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

export interface TAIAvailability {
  isAIAvailable: boolean;
  aiUnavailableReason?: TAIUnavailableReason;
}

interface AITranslateButtonProps {
  readonly label: string;
  readonly onClick: () => void;
  readonly onStop: () => void;
  readonly availability: TAIAvailability;
  readonly hasMissing: boolean;
  readonly isRunning: boolean;
}

/**
 * Fills missing translations with AI. While it can't, it stays in place and its tooltip says why. While it
 * runs, a Stop button is beside it.
 */
export const AITranslateButton = ({
  label,
  onClick,
  onStop,
  availability,
  hasMissing,
  isRunning,
}: AITranslateButtonProps) => {
  const { t } = useTranslation();
  let disabledReason: string | null = null;
  if (!availability.isAIAvailable) {
    disabledReason = getAIUnavailableMessage(availability.aiUnavailableReason, t);
  } else if (!hasMissing) {
    disabledReason = t("workspace.surveys.edit.ai_translation_all_fields_populated");
  }

  if (isRunning) {
    return (
      <div className="flex items-center gap-2">
        {/* Not the button's own loading state, which hides the label. */}
        <Button type="button" size="sm" variant="secondary" disabled>
          <Loader2Icon className="animate-spin" aria-hidden="true" />
          {label}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onStop} data-stop-translation>
          {t("workspace.translations.stop")}
        </Button>
      </div>
    );
  }

  return (
    <TooltipRenderer
      shouldRender={disabledReason !== null}
      tooltipContent={disabledReason}
      triggerClass="inline-block"
      focusableTrigger>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        onClick={onClick}
        disabled={disabledReason !== null}>
        {/* Only once the reason is known: the check is still loading right after the editor opens. */}
        {availability.aiUnavailableReason ? (
          <LockIcon aria-hidden="true" />
        ) : (
          <SparklesIcon aria-hidden="true" />
        )}
        {label}
      </Button>
    </TooltipRenderer>
  );
};

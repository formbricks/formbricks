"use client";

import { LockIcon, SparklesIcon } from "lucide-react";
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
  readonly availability: TAIAvailability;
  readonly hasMissing: boolean;
  readonly isRunning: boolean;
}

/** Fills missing translations with AI. While it can't, it stays in place and its tooltip says why. */
export const AITranslateButton = ({
  label,
  onClick,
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
  const showsReason = disabledReason !== null && !isRunning;

  return (
    <TooltipRenderer
      shouldRender={showsReason}
      tooltipContent={disabledReason}
      triggerClass="inline-block"
      focusableTrigger>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        onClick={onClick}
        loading={isRunning}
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

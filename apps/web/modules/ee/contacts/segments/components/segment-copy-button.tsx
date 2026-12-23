import { LockIcon } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { TSegment } from "@formbricks/types/segment";
import { Button } from "@/modules/ui/components/button";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { hasLockedSurveyInteractionRule } from "../lib/survey-interaction-rule";

// Copying a locked rule would drop the surveys the viewer can't see (ENG-7539).
export function SegmentCopyButton({
  segment,
  canCopy,
  onCopy,
  label,
}: Readonly<{ segment: TSegment; canCopy: boolean; onCopy: () => void; label?: string }>) {
  const { t } = useTranslation();
  const hintId = useId();
  const hidden = hasLockedSurveyInteractionRule(segment.filters);
  const locked = hidden || !canCopy;
  const hint = hidden
    ? t("workspace.segments.clone_and_edit_segment_locked_hint")
    : t("workspace.segments.restricted_surveys_cannot_be_used_in_segments");

  return (
    <TooltipRenderer shouldRender={locked} tooltipContent={hint}>
      <Button
        aria-disabled={locked || undefined}
        aria-describedby={locked ? hintId : undefined}
        onClick={() => {
          if (!locked) onCopy();
        }}
        size="sm"
        variant="secondary">
        {locked && <LockIcon aria-hidden="true" />}
        {label ?? t("common.copy")}
      </Button>
      {locked && (
        <span id={hintId} className="sr-only">
          {hint}
        </span>
      )}
    </TooltipRenderer>
  );
}

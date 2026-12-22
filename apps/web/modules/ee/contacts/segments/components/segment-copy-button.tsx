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
  onCopy,
  label,
}: Readonly<{ segment: TSegment; onCopy: () => void; label?: string }>) {
  const { t } = useTranslation();
  const hintId = useId();
  const locked = hasLockedSurveyInteractionRule(segment.filters);
  const hint = t("workspace.segments.clone_and_edit_segment_locked_hint");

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

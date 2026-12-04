import { CheckIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { RunBadgeTick } from "@/modules/ee/workflows/components/runs/run-badge-tick";
import {
  type TWorkflowCanvasDirection,
  WORKFLOW_CANVAS_CONNECTOR,
} from "@/modules/ee/workflows/lib/canvas-geometry";
import { Badge } from "@/modules/ui/components/badge";

const barStyle = (length: number, isHorizontal: boolean) => ({
  width: isHorizontal ? WORKFLOW_CANVAS_CONNECTOR.width : length,
  height: isHorizontal ? length : WORKFLOW_CANVAS_CONNECTOR.width,
  background: WORKFLOW_CANVAS_CONNECTOR.color,
});

/**
 * The end of an If/else or Switch branch with no step, when no step can be added there (pan mode, a
 * read-only workflow): two bars, like a flowchart's end mark, so the line doesn't just stop. The `+`
 * takes its place while editing. A path that ends on a step has none: the card is its end.
 */
export const BranchEndMarker = ({
  direction = "vertical",
}: Readonly<{ direction?: TWorkflowCanvasDirection }>) => {
  const isHorizontal = direction === "horizontal";
  return (
    <div aria-hidden="true" className={cn("flex items-center gap-1", isHorizontal ? "flex-row" : "flex-col")}>
      <div style={barStyle(20, isHorizontal)} />
      <div style={barStyle(10, isHorizontal)} />
    </div>
  );
};

/**
 * The end of an empty branch the shown run took (Runs view, review point 40): shaped like a step card
 * (same size, a slate chip with a green check, "End" / "The run ended here.") with "Succeeded" above
 * it, so the path the run took ends somewhere visible.
 */
export const TakenBranchEnd = () => {
  const { t } = useTranslation();
  return (
    <div className="relative flex w-64 items-start gap-2.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2.5 shadow-card-sm">
      <span className="absolute -top-8 right-0">
        <Badge
          text={t("common.succeeded")}
          type="success"
          size="tiny"
          icon={<RunBadgeTick tick="single" />}
        />
      </span>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-slate-100">
        <CheckIcon className="size-4 text-green-600" strokeWidth={1.75} aria-hidden="true" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[13px] leading-tight font-semibold text-slate-900">
          {t("workspace.workflows.run_branch_end_title")}
        </span>
        <span className="text-xs leading-tight text-slate-500">
          {t("workspace.workflows.run_branch_ended")}
        </span>
      </div>
    </div>
  );
};

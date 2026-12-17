"use client";

import { PanelLeftCloseIcon, PanelLeftOpenIcon, PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import type { TBadgeType } from "@/modules/ee/workflows/lib/display";
import { Button } from "@/modules/ui/components/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipRenderer,
  TooltipTrigger,
} from "@/modules/ui/components/tooltip";

type TPanelSide = "left" | "right";

/**
 * The collapse button of an editor side panel (review point 5): in the panel's own header, next to its
 * title, like the main navigation's, with the icon of the side the panel is on.
 */
export const WorkflowPanelCollapseButton = ({
  side,
  onCollapse,
}: Readonly<{ side: TPanelSide; onCollapse: () => void }>) => {
  const { t } = useTranslation();
  return (
    <TooltipRenderer tooltipContent={t("workspace.workflows.collapse_panel")} triggerClass="flex shrink-0">
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0 text-slate-500"
        aria-label={t("workspace.workflows.collapse_panel")}
        onClick={onCollapse}>
        {side === "right" ? <PanelRightCloseIcon /> : <PanelLeftCloseIcon />}
      </Button>
    </TooltipRenderer>
  );
};

/**
 * What stays of a collapsed side panel (review point 5, as in Attio and the approved mockup): a pill
 * floating in the canvas's corner on the panel's side, with the panel's icon and name (the open step,
 * or "Runs"), an optional status dot (a run's or step's result) and the expand icon. The whole pill is
 * one button, so a click anywhere on it brings the panel back.
 */
export const WorkflowPanelPill = ({
  side,
  icon,
  label,
  status,
  onExpand,
}: Readonly<{
  side: TPanelSide;
  /** Without one, the status dot leads the label. */
  icon?: ReactNode;
  label: string;
  /** The colour of the status badge it restates (a run's or a step's), so dot and badge agree. */
  status?: TBadgeType;
  onExpand: () => void;
}>) => {
  const { t } = useTranslation();
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            onClick={onExpand}
            aria-label={`${t("workspace.workflows.expand_panel")}: ${label}`}
            className={cn(
              "absolute top-3 z-10 flex h-auto max-w-[300px] justify-start gap-2 rounded-full border border-slate-200 bg-white py-1 pl-1.5 text-left shadow-md transition-shadow hover:bg-white hover:shadow-lg focus-visible:ring-brand-dark focus-visible:ring-offset-0",
              side === "right" ? "right-3" : "left-3",
              icon ? "pr-2" : "pr-2 pl-3"
            )}>
            {icon ? <span className="shrink-0">{icon}</span> : null}
            {status && !icon ? <PillStatusDot status={status} /> : null}
            <span className="truncate text-sm font-semibold text-slate-900">{label}</span>
            {status && icon ? <PillStatusDot status={status} /> : null}
            <span
              className="flex size-6 shrink-0 items-center justify-center text-slate-500"
              aria-hidden="true">
              {side === "right" ? (
                <PanelRightOpenIcon className="size-4" />
              ) : (
                <PanelLeftOpenIcon className="size-4" />
              )}
            </span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t("workspace.workflows.expand_panel")}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};

const PillStatusDot = ({ status }: Readonly<{ status: TBadgeType }>) => (
  <span
    aria-hidden="true"
    className={cn(
      "size-2 shrink-0 rounded-full",
      status === "success" && "bg-emerald-500",
      status === "error" && "bg-red-500",
      status === "warning" && "bg-amber-400",
      status === "gray" && "bg-slate-300"
    )}
  />
);

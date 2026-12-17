"use client";

import * as Collapsible from "@radix-ui/react-collapsible";
import { ChevronDownIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";

export type TEditorPanelAttention = "error" | "warning";

export interface EditorPanelProps {
  title: string;
  icon: LucideIcon;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * What the folded header says about the panel's values: text, swatches or an icon, never a control. Never
   * empty: when nothing is set it names the default ("Workspace default", "Off").
   */
  summary: ReactNode;
  /**
   * A dot after the title, open or closed. Only a mark: the editor opens the panel when a save or publish is
   * refused for something in it.
   */
  attention?: TEditorPanelAttention;
  /** What the panel is for. Shown at the top of the open panel, not in the header. */
  description?: ReactNode;
  /** A small mark after the title, e.g. the plan badge of a feature behind an upgrade. */
  badge?: ReactNode;
  children: ReactNode;
  className?: string;
  /** The root's id, for an editor that scrolls to the panel. */
  id?: string;
  /** The toggle's id. */
  triggerId?: string;
}

export const EditorPanelAttentionDot = ({ kind }: Readonly<{ kind: TEditorPanelAttention }>) => {
  const { t } = useTranslation();
  return (
    <>
      <span
        className={cn("size-1.5 shrink-0 rounded-full", kind === "error" ? "bg-red-500" : "bg-amber-500")}
        aria-hidden="true"
      />
      <span className="sr-only">{kind === "error" ? t("common.error") : t("common.warning")}</span>
    </>
  );
};

/**
 * A folding card of an editor (the survey editor's Settings and Styling tabs, Creatives, brand kits): icon,
 * title, an attention dot and, while folded, a one-line summary of its values at the end of the header. The
 * summary is part of the toggle's accessible name ("Card, 8 px") and leaves it while open; the description
 * then sits at the top of the body.
 */
export const EditorPanel = ({
  title,
  icon: Icon,
  open,
  onOpenChange,
  summary,
  attention,
  description,
  badge,
  children,
  className,
  id,
  triggerId,
}: Readonly<EditorPanelProps>) => (
  <Collapsible.Root
    id={id}
    open={open}
    onOpenChange={onOpenChange}
    className={cn("rounded-xl border border-slate-200 bg-white shadow-xs", className)}>
    <h3 className="text-sm">
      <Collapsible.Trigger
        id={triggerId}
        className="group flex w-full items-center gap-2 rounded-xl px-5 py-4 text-left transition-colors hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:outline-hidden data-[state=open]:rounded-b-none">
        <Icon className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
        <span className="font-semibold whitespace-nowrap text-slate-900">{title}</span>
        {badge}
        {attention && <EditorPanelAttentionDot kind={attention} />}
        <span className="ml-auto flex min-w-0 items-center gap-2 text-xs text-slate-500 group-data-[state=open]:invisible">
          {typeof summary === "string" ? <span className="truncate">{summary}</span> : summary}
        </span>
        <ChevronDownIcon
          className="size-4 shrink-0 text-slate-400 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </Collapsible.Trigger>
    </h3>
    <Collapsible.Content className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">
      <div className="space-y-4 px-5 pb-5">
        {description && <p className="text-xs text-slate-500">{description}</p>}
        {children}
      </div>
    </Collapsible.Content>
  </Collapsible.Root>
);

"use client";

import { type LucideIcon } from "lucide-react";
import { type ReactNode, createContext, useContext, useMemo } from "react";
import { cn } from "@/lib/cn";
import {
  EditorPanel as SharedEditorPanel,
  type TEditorPanelAttention,
} from "@/modules/ui/components/editor-panel";
import { Tabs, TabsList, TabsTrigger } from "@/modules/ui/components/tabs";
import type { TEditorPanelId } from "../../lib/editor-panels";

interface TEditorPanels {
  openPanels: ReadonlySet<TEditorPanelId>;
  setPanelsOpen: (ids: readonly TEditorPanelId[], open: boolean) => void;
}

/**
 * Which folding panels are open. The editor keeps it above the tabs, which unmount when switched, so a
 * panel stays open across tab switches, and so a flagged issue can open the panel that fixes it.
 */
const EditorPanelsContext = createContext<TEditorPanels | null>(null);

export const EditorPanelsProvider = ({
  openPanels,
  setPanelsOpen,
  children,
}: Readonly<TEditorPanels & { children: ReactNode }>) => {
  const panels = useMemo(() => ({ openPanels, setPanelsOpen }), [openPanels, setPanelsOpen]);
  return <EditorPanelsContext.Provider value={panels}>{children}</EditorPanelsContext.Provider>;
};

export const useEditorPanels = (): TEditorPanels => {
  const panels = useContext(EditorPanelsContext);
  if (!panels) throw new Error("useEditorPanels must be used within an EditorPanelsProvider");
  return panels;
};

export interface TEditorPanelFold {
  id: TEditorPanelId;
  /** What the closed header says about the panel's values: text, swatches or an icon, never a control. */
  summary: ReactNode;
  /** A dot in the header, open or closed. Only a mark: the editor opens panels for flagged issues. */
  attention?: TEditorPanelAttention;
}

type TEditorPanelProps = {
  title: string;
  icon?: LucideIcon;
  description?: string;
  children: ReactNode;
  className?: string;
} & (
  | {
      /** A control at the header's end that scopes the whole card. Not on a folding panel. */
      action?: ReactNode;
      fold?: never;
    }
  | {
      /** Folds the panel to one row whose header is its toggle, so it takes no `action`. */
      fold: TEditorPanelFold;
      action?: never;
      icon: LucideIcon;
    }
);

export const EditorPanel = (props: Readonly<TEditorPanelProps>) => {
  if (props.fold) {
    return (
      <FoldingEditorPanel
        title={props.title}
        icon={props.icon}
        description={props.description}
        fold={props.fold}
        className={props.className}>
        {props.children}
      </FoldingEditorPanel>
    );
  }
  const { title, icon: Icon, description, action, children, className } = props;
  return (
    <section className={cn("space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs", className)}>
      <header className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            {Icon && <Icon className="size-4 text-slate-500" aria-hidden="true" />}
            {title}
          </h3>
          {action}
        </div>
        {description && <p className="text-xs text-slate-500">{description}</p>}
      </header>
      {children}
    </section>
  );
};

/** A panel folded to its header, the shared `EditorPanel`, with its open state from the editor. */
const FoldingEditorPanel = ({
  title,
  icon,
  description,
  fold,
  children,
  className,
}: Readonly<{
  title: string;
  icon: LucideIcon;
  description?: string;
  fold: TEditorPanelFold;
  children: ReactNode;
  className?: string;
}>) => {
  const { openPanels, setPanelsOpen } = useEditorPanels();
  return (
    <SharedEditorPanel
      title={title}
      icon={icon}
      description={description}
      open={openPanels.has(fold.id)}
      onOpenChange={(open) => setPanelsOpen([fold.id], open)}
      summary={fold.summary}
      attention={fold.attention}
      className={className}>
      {children}
    </SharedEditorPanel>
  );
};

export const EditorField = ({
  label,
  htmlFor,
  hint,
  children,
  className,
}: Readonly<{
  label: string;
  htmlFor?: string;
  /** Shown muted after the label, e.g. "Optional" or "From top". */
  hint?: string;
  children: React.ReactNode;
  className?: string;
}>) => (
  <div className={cn("space-y-1.5", className)}>
    <label htmlFor={htmlFor} className="flex items-baseline gap-1.5 text-sm font-medium text-slate-700">
      {label}
      {hint && <span className="text-xs font-normal text-slate-400">{hint}</span>}
    </label>
    {children}
  </div>
);

export interface TSegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  /** Icon-only segments still need a name for assistive tech. */
  hideLabel?: boolean;
}

/** A small segmented control on top of the kit Tabs, for picks among two to four options. */
export const Segmented = <T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  fill,
}: Readonly<{
  value: T;
  onChange: (value: T) => void;
  options: TSegmentOption<T>[];
  ariaLabel: string;
  fill?: boolean;
}>) => (
  <Tabs value={value} onValueChange={(next) => onChange(next as T)}>
    <TabsList aria-label={ariaLabel} width={fill ? "fill" : "fit"}>
      {options.map(({ value: optionValue, label, icon: Icon, hideLabel }) => (
        <TabsTrigger
          key={optionValue}
          value={optionValue}
          aria-label={hideLabel ? label : undefined}
          icon={Icon ? <Icon className="size-4" aria-hidden="true" /> : undefined}
          className="gap-1.5">
          {hideLabel ? null : label}
        </TabsTrigger>
      ))}
    </TabsList>
  </Tabs>
);

"use client";

import * as Collapsible from "@radix-ui/react-collapsible";
import { ChevronDownIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { TBrandKitEmailLook } from "@/modules/brand-kits/lib/kit-look";

interface StylePanelProps {
  title: string;
  icon: LucideIcon;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the folded header says about the panel's values: text or swatches, never a control. */
  summary?: ReactNode;
  children: ReactNode;
}

/**
 * One folding panel of the Style tab, the Creatives editor's: icon, title and, while folded, its values at
 * the end of the header. The summary is part of the toggle's accessible name and leaves it while open.
 */
export const StylePanel = ({
  title,
  icon: Icon,
  open,
  onOpenChange,
  summary,
  children,
}: Readonly<StylePanelProps>) => (
  <Collapsible.Root
    open={open}
    onOpenChange={onOpenChange}
    className="rounded-xl border border-slate-200 bg-white shadow-xs">
    <h3 className="text-sm">
      <Collapsible.Trigger className="group flex w-full items-center gap-2 rounded-xl px-5 py-4 text-left transition-colors hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:outline-hidden data-[state=open]:rounded-b-none">
        <Icon className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
        <span className="font-semibold whitespace-nowrap text-slate-900">{title}</span>
        <span className="ml-auto flex min-w-0 items-center gap-2 text-xs text-slate-500 group-data-[state=open]:invisible">
          {summary}
        </span>
        <ChevronDownIcon
          className="size-4 shrink-0 text-slate-400 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </Collapsible.Trigger>
    </h3>
    <Collapsible.Content className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">
      <div className="space-y-4 px-5 pb-5">{children}</div>
    </Collapsible.Content>
  </Collapsible.Root>
);

/** A color dot for a folded panel's summary. */
export const Swatch = ({ color }: Readonly<{ color: string }>) => (
  <span
    aria-hidden="true"
    className="size-3.5 shrink-0 rounded-full border border-slate-300"
    style={{ backgroundColor: color }}
  />
);

/**
 * A tiny email in a kit's email colors (a Send email step's kit picker): the Canvas background, the card on
 * it in Card background, and a Brand bar where the email's button sits. Decorative: the control it sits in
 * carries the name. The border keeps a white canvas visible on a white menu.
 */
export const EmailLookSwatch = ({ look }: Readonly<{ look: TBrandKitEmailLook }>) => (
  <span
    aria-hidden="true"
    className="flex h-4 w-[22px] shrink-0 items-center justify-center rounded-[3px] border border-slate-300"
    style={{ backgroundColor: look.canvasBackground }}>
    <span className="relative h-[9px] w-3.5 rounded-[2px]" style={{ backgroundColor: look.cardBackground }}>
      <span
        className="absolute bottom-[1.5px] left-[1.5px] h-[2.5px] w-1.5 rounded-[1px]"
        style={{ backgroundColor: look.brand }}
      />
    </span>
  </span>
);

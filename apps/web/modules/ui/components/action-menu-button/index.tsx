"use client";

import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button, type ButtonProps } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";

export interface ActionMenuButtonItem {
  id: string;
  /** Icon shown in the item's tile, e.g. a lucide icon at size-4. */
  icon: ReactNode;
  label: string;
  /** One short line under the label saying what the action does. */
  description?: string;
  disabled?: boolean;
  onSelect: () => void;
}

interface ActionMenuButtonProps {
  label: string;
  /** Shown before the label, e.g. `<AiIcon tone="ai-light" />`. */
  icon?: ReactNode;
  items: readonly ActionMenuButtonItem[];
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  disabled?: boolean;
  loading?: boolean;
  align?: "start" | "center" | "end";
  className?: string;
  /** Where focus goes when the menu closes; call `event.preventDefault()` to keep it off the button. */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * One button that opens a menu of related actions, each with an icon tile, a label and a short
 * description. Use it when a page offers a few variants of one action (Refresh topics / Start over)
 * instead of a row of sibling buttons.
 */
export const ActionMenuButton = ({
  label,
  icon,
  items,
  variant = "default",
  size,
  disabled = false,
  loading = false,
  align = "end",
  className,
  onCloseAutoFocus,
}: Readonly<ActionMenuButtonProps>) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild disabled={disabled || loading || items.length === 0}>
      <Button variant={variant} size={size} loading={loading} className={className}>
        {icon}
        {label}
        <ChevronDownIcon className="size-4" aria-hidden />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align={align} className="w-72 p-1" onCloseAutoFocus={onCloseAutoFocus}>
      {items.map((item) => (
        <DropdownMenuItem
          key={item.id}
          disabled={item.disabled}
          onSelect={item.onSelect}
          className="items-start gap-x-3 px-2 py-2">
          <span
            className="flex size-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600"
            aria-hidden>
            {item.icon}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="text-sm font-medium text-slate-900">{item.label}</span>
            {item.description && (
              <span className="text-xs font-normal text-slate-500">{item.description}</span>
            )}
          </span>
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

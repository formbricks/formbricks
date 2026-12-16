"use client";

import { ChevronDownIcon, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";

export interface StatusActionButtonItem {
  id: string;
  /** Names the change, with its object: "Pause survey", "Close creative". */
  label: string;
  /** Shown before the label in the menu; the button itself has none. */
  icon?: LucideIcon;
  onSelect: () => void;
}

interface StatusActionButtonProps {
  /** The changes offered from the current status. The first is the button; the rest sit behind its arrow. */
  actions: readonly StatusActionButtonItem[];
  disabled?: boolean;
  loading?: boolean;
  /** `sm` in an editor header, whose buttons are all `sm`; `default` on a summary page. */
  size?: "default" | "sm";
}

/**
 * The control beside a status badge where the status can change: a `secondary` button that names the
 * change ("Pause survey"), split with an arrow that holds the other changes ("Close survey"). Secondary,
 * so the page's one primary button stays the only dark one. Renders nothing when no change is offered.
 */
export const StatusActionButton = ({
  actions,
  disabled = false,
  loading = false,
  size = "default",
}: Readonly<StatusActionButtonProps>) => {
  const { t } = useTranslation();
  const [primary, ...more] = actions;
  if (!primary) return null;

  return (
    <div className="flex">
      <Button
        variant="secondary"
        size={size}
        onClick={primary.onSelect}
        disabled={disabled}
        loading={loading}
        className={more.length > 0 ? "rounded-r-none" : undefined}>
        {primary.label}
      </Button>
      {more.length > 0 && (
        <DropdownMenu>
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild disabled={disabled || loading}>
                  <Button
                    variant="secondary"
                    size="icon"
                    aria-label={t("common.more_status_changes")}
                    className={cn("w-8 rounded-l-none border-l-0", size === "sm" && "h-8")}>
                    <ChevronDownIcon />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>{t("common.more_status_changes")}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <DropdownMenuContent align="end" className="w-48">
            {more.map(({ id, label, icon: Icon, onSelect }) => (
              <DropdownMenuItem
                key={id}
                icon={Icon ? <Icon className="size-4" /> : undefined}
                onSelect={onSelect}>
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
};

import { LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { Kbd } from "@/modules/ui/components/kbd";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { Button } from "../button";

interface IconAction {
  icon: LucideIcon | null;
  tooltip: string;
  /**
   * Single-key shortcut that runs the same action, shown as a key cap on the button itself. On the
   * tooltip alone it only reaches someone already hovering the icon they were looking for, which is
   * exactly the user who does not need it - so it sits in the bar, visible without interaction.
   */
  shortcut?: string;
  /** Lands on the button's `onClick`, so it may be async like any JSX handler; it handles its own errors. */
  onClick?: () => void | Promise<void>;
  isVisible?: boolean;
  disabled?: boolean;
  /**
   * Why the action isn't available. The button then shows as disabled and the tooltip says why. It is
   * `aria-disabled`, not `disabled`: a disabled button gets no hover or focus, so the reason would never show.
   */
  disabledReason?: string;
  isLoading?: boolean;
  iconClassName?: string;
}

interface IconBarProps {
  readonly actions: IconAction[];
}

export const IconBar = ({ actions }: IconBarProps) => {
  const visibleActions = actions.filter((action) => action.isVisible);

  if (visibleActions.length === 0) return null;

  return (
    <div
      className="flex items-center justify-center divide-x rounded-md border border-slate-300 bg-white"
      role="toolbar"
      aria-label="Action buttons">
      {visibleActions.map((action, index) => (
        <span key={`${action.tooltip}-${index}`}>
          <TooltipRenderer tooltipContent={action.disabledReason ?? action.tooltip}>
            <Button
              variant="ghost"
              className={cn(
                "border-none not-aria-disabled:hover:bg-slate-50",
                action.shortcut && "w-auto gap-1.5 px-2.5"
              )}
              size="icon"
              onClick={action.disabledReason ? undefined : action.onClick}
              disabled={action.disabled}
              aria-disabled={action.disabledReason ? true : undefined}
              loading={action.isLoading}
              aria-keyshortcuts={action.shortcut}
              aria-label={action.tooltip}>
              {action.icon ? <action.icon className={action.iconClassName} /> : null}
              {action.shortcut ? (
                // Hidden from the accessible name, which `aria-label` owns; `aria-keyshortcuts`
                // above is what announces the shortcut itself.
                <Kbd aria-hidden="true">{action.shortcut.toUpperCase()}</Kbd>
              ) : null}
            </Button>
          </TooltipRenderer>
        </span>
      ))}
    </div>
  );
};

"use client";

import { Check, Copy } from "lucide-react";
import React from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";

interface BadgeContentProps {
  readonly id: string | number;
  readonly isCopyEnabled: boolean;
  readonly className?: string;
  readonly handleCopy: (e: React.MouseEvent<HTMLButtonElement>) => void;
  readonly isHovered: boolean;
  readonly setIsHovered: (hovered: boolean) => void;
  readonly shouldShowIcon: boolean;
  readonly isCopied: boolean;
  readonly label?: string;
}

export const BadgeContent: React.FC<BadgeContentProps> = ({
  id,
  isCopyEnabled,
  className,
  handleCopy,
  isHovered,
  setIsHovered,
  shouldShowIcon,
  isCopied,
  label,
}) => {
  const { t } = useTranslation();
  // Radix opens the tooltip on hover (after the provider's delay) and focus. Pressing the badge closes it,
  // so after a copy it stays open while the pointer or focus is still on the badge, to show "Copied".
  const [isTooltipOpen, setIsTooltipOpen] = React.useState(false);
  const getAriaLabel = () => {
    const prefix = t("common.copy");
    const labelPart = label ? ` ${label}` : "";
    return `${prefix}${labelPart} ${id}`;
  };

  const getButtonClasses = () => {
    const baseClasses =
      "inline-flex cursor-default items-center gap-2 rounded-md border border-slate-200 px-2 py-1 text-xs font-regular text-slate-500";
    const interactiveClasses =
      "cursor-pointer hover:border-transparent hover:text-slate-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2";
    const hoverBg = isCopied ? "hover:bg-slate-900" : "hover:bg-slate-900/80";

    return cn(baseClasses, isCopyEnabled && interactiveClasses, isCopyEnabled && hoverBg, className);
  };

  const renderIcon = () => {
    if (!shouldShowIcon) return null;

    return (
      <div
        data-testid="copy-icon"
        className="flex size-4 items-center justify-center rounded-sm transition-colors">
        {isCopied ? <Check className="size-4" /> : <Copy className="h-4 w-4" />}
      </div>
    );
  };

  const content = isCopyEnabled ? (
    <button
      type="button"
      className={getButtonClasses()}
      onClick={handleCopy}
      onFocus={() => setIsHovered(true)}
      onBlur={() => setIsHovered(false)}
      onMouseEnter={() => setIsHovered(true)}
      aria-label={getAriaLabel()}
      onMouseLeave={() => setIsHovered(false)}>
      <span>{id}</span>
      {renderIcon()}
    </button>
  ) : (
    <span className={getButtonClasses()}>
      <span>{id}</span>
      {renderIcon()}
    </span>
  );

  const getTooltipContent = () => {
    if (isCopied) {
      return t("common.copied");
    }
    return t("common.copy");
  };

  if (!isCopyEnabled) {
    return content;
  }

  return (
    <TooltipProvider>
      <Tooltip open={isTooltipOpen || (isCopied && isHovered)} onOpenChange={setIsTooltipOpen}>
        <TooltipTrigger asChild>{content}</TooltipTrigger>
        <TooltipContent className="translate-y-[2px]">
          <p>{getTooltipContent()}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};

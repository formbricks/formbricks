"use client";

import { MoonIcon, SunIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { type TStylingAppearance } from "@/lib/styling/dark-mode";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";

interface PreviewAppearanceSwitchProps {
  appearance: TStylingAppearance;
  onChange: (appearance: TStylingAppearance) => void;
  /** Padding of each option, to match the size of the pill it sits next to. */
  optionClassName?: string;
}

/** Sun / moon switch under a styling preview; drives the same appearance as the Light / Dark toggle. */
export const PreviewAppearanceSwitch = ({
  appearance,
  onChange,
  optionClassName = "h-7 px-3",
}: Readonly<PreviewAppearanceSwitchProps>) => {
  const { t } = useTranslation();

  return (
    <div className="flex rounded-full border-2 border-slate-300 p-1">
      {(
        [
          ["light", SunIcon, t("workspace.look.appearance_light")],
          ["dark", MoonIcon, t("workspace.look.appearance_dark")],
        ] as const
      ).map(([value, Icon, label]) => (
        <TooltipProvider key={value}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={label}
                aria-pressed={appearance === value}
                className={cn(
                  "flex cursor-pointer items-center justify-center rounded-full text-slate-700",
                  optionClassName,
                  appearance === value && "bg-slate-200"
                )}
                onClick={() => onChange(value)}>
                <Icon className="size-4" aria-hidden />
              </button>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ))}
    </div>
  );
};

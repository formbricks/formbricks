"use client";

import { useId } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { COLOR_DEFAULTS } from "@/lib/styling/constants";
import { Badge } from "@/modules/ui/components/badge";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";
import type { TBrandKitOption } from "../lib/kit-look";

interface BrandKitPickerProps {
  kits: ReadonlyArray<TBrandKitOption>;
  value: string;
  onChange: (brandKitId: string) => void;
  /** The accessible name of the group: the visible heading it sits under. */
  "aria-labelledby": string;
  disabled?: boolean;
  /** Marks the workspace's default kit with a "Default" badge. */
  showDefaultBadge?: boolean;
  className?: string;
}

/**
 * The kit picker of the survey editor's Styling tab and the Appearance page (ENG-7663): one card per kit
 * with a radio button, a sketch of a survey card in the kit's brand color, its logo and its name.
 */
export const BrandKitPicker = ({
  kits,
  value,
  onChange,
  disabled = false,
  showDefaultBadge = false,
  className,
  "aria-labelledby": labelledBy,
}: Readonly<BrandKitPickerProps>) => {
  const { t } = useTranslation();
  const idPrefix = useId();

  return (
    <RadioGroup
      value={value}
      onValueChange={onChange}
      disabled={disabled}
      aria-labelledby={labelledBy}
      className={cn("grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3", className)}>
      {kits.map((kit) => {
        const itemId = `${idPrefix}-${kit.id}`;
        const brandColor = kit.styling.brandColor?.light ?? COLOR_DEFAULTS.brandColor;
        const isSelected = kit.id === value;
        return (
          <div
            key={kit.id}
            className={cn(
              "relative rounded-xl border bg-white shadow-xs transition-colors",
              isSelected ? "border-slate-800" : "border-slate-200",
              !disabled && "hover:border-slate-400",
              disabled && "opacity-60"
            )}>
            <div
              aria-hidden="true"
              className="flex h-20 items-center justify-center rounded-t-xl border-b border-slate-200 bg-slate-50">
              <div className="w-28 rounded-md border border-slate-200 bg-white p-1.5">
                <div className="mb-1 h-1 w-14 rounded-full bg-slate-800" />
                <div className="mb-1.5 h-2 w-full rounded-sm border border-slate-200" />
                <div className="ml-auto h-2.5 w-8 rounded-sm" style={{ backgroundColor: brandColor }} />
              </div>
            </div>
            <div className="flex items-center gap-2 p-3">
              <RadioGroupItem value={kit.id} id={itemId} className="shrink-0" />
              {kit.logo?.url && (
                // eslint-disable-next-line @next/next/no-img-element -- user-uploaded logos, any host
                <img src={kit.logo.url} alt="" className="h-4 w-auto max-w-16 object-contain" />
              )}
              {/* The label covers the whole card, so a click anywhere on it picks the kit. */}
              <label
                htmlFor={itemId}
                className={cn(
                  "truncate text-sm font-medium text-slate-900 after:absolute after:inset-0 after:rounded-xl",
                  disabled ? "cursor-not-allowed" : "cursor-pointer"
                )}>
                {kit.name}
              </label>
              {showDefaultBadge && kit.isWorkspaceDefault && (
                <Badge type="gray" size="tiny" text={t("common.default")} className="ml-auto shrink-0" />
              )}
            </div>
          </div>
        );
      })}
    </RadioGroup>
  );
};

"use client";

import { useId } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Label } from "@/modules/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";
import { BRAND_KIT_LOGO_PLACEMENTS } from "../../lib/logo-placement";
import type { TBrandKitLogoPlacement } from "../../types";

interface KitLogoPlacementFieldProps {
  value: TBrandKitLogoPlacement;
  onChange: (placement: TBrandKitLogoPlacement) => void;
}

const isLogoPlacement = (value: string): value is TBrandKitLogoPlacement =>
  (BRAND_KIT_LOGO_PLACEMENTS as readonly string[]).includes(value);

/** Where the picture's logo block sits on the page (top placements) or on the card. */
const PICTURE_LOGO_CLASS: Record<TBrandKitLogoPlacement, string> = {
  topLeft: "top-3 left-3",
  topCenter: "top-3 left-1/2 -translate-x-1/2",
  topRight: "top-3 right-3",
  card: "top-2 left-2",
};

/**
 * Where link surveys show the kit's logo (ENG-7668): top left, top center, top right or on the card. The
 * same radio group with a picture as App survey placement; arrow keys move between the options. Saved with
 * the kit.
 */
export const KitLogoPlacementField = ({ value, onChange }: Readonly<KitLogoPlacementFieldProps>) => {
  const { t } = useTranslation();
  const labelId = useId();
  const optionId = useId();

  const options: { value: TBrandKitLogoPlacement; label: string }[] = [
    { value: "topLeft", label: t("workspace.settings.brand_kits.editor.logo_placement_top_left") },
    { value: "topCenter", label: t("workspace.settings.brand_kits.editor.logo_placement_top_center") },
    { value: "topRight", label: t("workspace.settings.brand_kits.editor.logo_placement_top_right") },
    { value: "card", label: t("workspace.settings.brand_kits.editor.logo_placement_card") },
  ];
  const isOnCard = value === "card";
  const logoBlock = (
    <div className={cn("absolute h-3 w-8 rounded-xs bg-slate-700", PICTURE_LOGO_CLASS[value])} />
  );

  return (
    <div className="space-y-3">
      <p id={labelId} className="text-sm font-medium text-slate-800">
        {t("workspace.settings.brand_kits.editor.logo_placement")}
      </p>
      <div className="flex gap-4">
        <RadioGroup
          aria-labelledby={labelId}
          value={value}
          onValueChange={(next) => {
            if (isLogoPlacement(next)) onChange(next);
          }}
          className="shrink-0 gap-y-2">
          {options.map((option) => (
            <div key={option.value} className="flex items-center gap-x-2 whitespace-nowrap">
              <RadioGroupItem id={`${optionId}-${option.value}`} value={option.value} />
              <Label htmlFor={`${optionId}-${option.value}`} className="cursor-pointer text-slate-900">
                {option.label}
              </Label>
            </div>
          ))}
        </RadioGroup>
        {/* A link survey page in miniature: the page, the survey card centred on it, the logo block. */}
        <div aria-hidden="true" className="relative aspect-[16/10] w-full max-w-xs rounded-md bg-slate-200">
          {isOnCard ? null : logoBlock}
          <div className="absolute inset-x-[22%] top-[28%] bottom-[14%] rounded-md bg-white p-2 shadow-xs">
            {isOnCard ? logoBlock : null}
            <div className={cn("space-y-1.5", isOnCard ? "pt-5" : "pt-1")}>
              <div className="h-1.5 w-3/4 rounded-full bg-slate-300" />
              <div className="h-1.5 w-1/2 rounded-full bg-slate-200" />
            </div>
            <div className="absolute right-2 bottom-2 h-2.5 w-8 rounded-sm bg-slate-400" />
          </div>
        </div>
      </div>
    </div>
  );
};

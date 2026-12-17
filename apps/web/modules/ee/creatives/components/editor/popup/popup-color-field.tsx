"use client";

import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { CreativeColorZodType } from "@formbricks/api-v3-schemas";
import { ColorPicker } from "@/modules/ui/components/color-picker";
import { OverridableField } from "@/modules/ui/components/overridable-field";
import { HEX_COLOR } from "../color-fields";

/**
 * A Section colour: a light value, and a dark one that follows the light value until it is set. The
 * picker reports partial input too; only a full `#rrggbb` is a colour the API takes.
 */
export const PopupColorField = ({
  color,
  onChange,
}: Readonly<{ color: CreativeColorZodType; onChange: (color: CreativeColorZodType) => void }>) => {
  const { t } = useTranslation();
  const ids = useId();
  const dark = color.dark ?? null;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <label htmlFor={`${ids}-light`} className="block text-sm font-medium text-slate-700">
          {t("workspace.creatives.popup.color_light")}
        </label>
        <ColorPicker
          id={`${ids}-light`}
          color={color.light}
          onChange={(value) => {
            if (HEX_COLOR.test(value)) onChange({ light: value.toLowerCase(), dark });
          }}
        />
      </div>
      <OverridableField
        label={t("workspace.creatives.popup.color_dark")}
        htmlFor={`${ids}-dark`}
        hint={t("workspace.creatives.popup.color_dark_follows_light")}
        resetLabel={t("workspace.creatives.popup.color_dark_reset")}
        onReset={dark === null ? undefined : () => onChange({ light: color.light, dark: null })}>
        <ColorPicker
          id={`${ids}-dark`}
          color={dark ?? ""}
          placeholderColor={color.light}
          onChange={(value) => {
            if (HEX_COLOR.test(value)) onChange({ light: color.light, dark: value.toLowerCase() });
          }}
        />
      </OverridableField>
    </div>
  );
};

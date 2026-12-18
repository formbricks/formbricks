"use client";

import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Switch } from "@/modules/ui/components/switch";
import { CUSTOM_STYLE_PANELS } from "../../lib/editor-panels";
import { useEditorPanels } from "./editor-primitives";

/**
 * "Add custom styles", at the top of every creative's Styling tab. Off locks the custom style cards, so
 * they close; on, Colors opens as the place to start. The values are kept either way.
 */
export const CustomStylesToggle = ({
  checked,
  onChange,
  description,
}: Readonly<{
  checked: boolean;
  onChange: (customStyles: boolean) => void;
  /** What the creative looks like while it is off. */
  description: string;
}>) => {
  const { t } = useTranslation();
  const id = useId();
  const { setPanelsOpen } = useEditorPanels();
  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex items-center justify-between gap-4">
        <label htmlFor={id} className="space-y-0.5">
          <span className="block text-sm font-semibold text-slate-900">
            {t("workspace.creatives.editor.custom_styles")}
          </span>
          <span className="block text-xs text-slate-500">{description}</span>
        </label>
        <Switch
          id={id}
          checked={checked}
          onCheckedChange={(customStyles) => {
            onChange(customStyles);
            setPanelsOpen(customStyles ? ["colors"] : CUSTOM_STYLE_PANELS, customStyles);
          }}
        />
      </div>
    </section>
  );
};

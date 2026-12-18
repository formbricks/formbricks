"use client";

import { MoonIcon, SunIcon } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { TCreativeColors } from "@formbricks/creatives";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { ColorPicker } from "@/modules/ui/components/color-picker";
import { OverridableField } from "@/modules/ui/components/overridable-field";
import type { TCreativeColorKey } from "../../lib/creative";
import { type TColorPatch, getOwnColor, withColorValue } from "../../lib/styling-form";
import { Segmented } from "./editor-primitives";

/** A colour the creative fields take: six hex digits, as the v3 schemas do. */
export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * Light / Dark, at the top of each card that differs by appearance (Colors, Custom CSS): in the body, as
 * a folding card's header is only its toggle. Every copy drives the one appearance the preview's sun /
 * moon switch drives too.
 */
export const AppearanceSwitch = ({
  appearance,
  onChange,
}: Readonly<{ appearance: TStylingAppearance; onChange: (appearance: TStylingAppearance) => void }>) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm font-medium text-slate-700">{t("common.appearance")}</span>
      <Segmented
        ariaLabel={t("common.appearance")}
        value={appearance}
        onChange={onChange}
        options={[
          { value: "light", label: t("workspace.look.appearance_light"), icon: SunIcon },
          { value: "dark", label: t("workspace.look.appearance_dark"), icon: MoonIcon },
        ]}
      />
    </div>
  );
};

/**
 * The Colors card's fields, Background, Text and Border, for the appearance being edited: each overrides
 * the colour the look gives (`shown`) while custom styles are on, and a reset hands it back. A dark colour
 * needs a light one: a colour left to the look takes the light colour on screen.
 */
export const ColorFields = ({
  theme,
  shown,
  appearance,
  isOn,
  inheritedLabel,
  onChange,
}: Readonly<{
  theme: Readonly<Record<TCreativeColorKey, { light: string; dark?: string | null } | null>>;
  /** The colours on screen per appearance: what a field left to the look shows. */
  shown: Readonly<Record<TStylingAppearance, TCreativeColors>>;
  appearance: TStylingAppearance;
  isOn: boolean;
  /** What a light field left to the look says it follows: the workspace or the brand kit. */
  inheritedLabel: { value: string; reset: string };
  onChange: (patch: TColorPatch) => void;
}>) => {
  const { t } = useTranslation();
  const ids = useId();
  const isDark = appearance === "dark";
  const colorHint = isDark ? t("workspace.creatives.editor.automatic_value") : inheritedLabel.value;
  const colorResetLabel = isDark ? t("workspace.look.appearance_use_automatic") : inheritedLabel.reset;
  const colorFields: { key: TCreativeColorKey; label: string }[] = [
    { key: "backgroundColor", label: t("workspace.creatives.editor.background_color") },
    { key: "textColor", label: t("workspace.creatives.editor.text_color") },
    { key: "borderColor", label: t("workspace.creatives.editor.border_color") },
  ];

  const setColor = (key: TCreativeColorKey, value: string | null) => {
    const patch = withColorValue(theme, key, appearance, value, shown.light[key]);
    if (patch) onChange(patch);
  };
  // In dark, a colour can be set once light has one to keep: not for a border light doesn't show.
  const canSetColor = (key: TCreativeColorKey) => !isDark || theme[key] !== null || shown.light[key] !== null;

  return (
    <>
      {isDark && (
        <Alert variant="info" size="small">
          <AlertDescription className="whitespace-normal">
            {t("workspace.creatives.editor.appearance_dark_description")}
          </AlertDescription>
        </Alert>
      )}
      <fieldset disabled={!isOn} className="min-w-0 space-y-3 disabled:opacity-60">
        {colorFields.map(({ key, label }) => {
          const own = getOwnColor(theme, key, appearance);
          const shownColor = shown[appearance][key];
          const canSet = canSetColor(key);
          return (
            <OverridableField
              key={key}
              label={label}
              htmlFor={`${ids}-${key}`}
              hint={canSet ? colorHint : t("workspace.creatives.editor.set_in_light_first")}
              resetLabel={colorResetLabel}
              onReset={isOn && own !== null ? () => setColor(key, null) : undefined}>
              <ColorPicker
                id={`${ids}-${key}`}
                color={isOn ? (own ?? "") : ""}
                placeholderColor={shownColor ?? undefined}
                placeholder={shownColor === null ? t("workspace.creatives.editor.no_border") : undefined}
                onChange={(value) => {
                  // The picker reports partial input too; only a full `#rrggbb` is a colour the API takes.
                  if (HEX_COLOR.test(value)) setColor(key, value.toLowerCase());
                }}
                disabled={!isOn || !canSet}
              />
            </OverridableField>
          );
        })}
      </fieldset>
    </>
  );
};

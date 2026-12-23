"use client";

import { MoonIcon } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { TCreativeColors } from "@formbricks/creatives";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { ColorPicker } from "@/modules/ui/components/color-picker";
import { OverridableField } from "@/modules/ui/components/overridable-field";
import type { TCreativeColorKey } from "../../lib/creative";
import { type TColorPatch, getOwnColor, withColorValue } from "../../lib/styling-form";

/** A colour the creative fields take: six hex digits, as the v3 schemas do. */
export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * At the top of each card that differs by appearance (Colors, Custom CSS), while Dark is edited: the
 * preview's sun / moon switch is the one control for it, as in the survey editor.
 */
export const AppearanceNote = ({ appearance }: Readonly<{ appearance: TStylingAppearance }>) => {
  const { t } = useTranslation();
  if (appearance !== "dark") return null;
  return (
    <p className="flex items-center gap-1.5 text-xs text-slate-500">
      <MoonIcon className="size-3.5 shrink-0" aria-hidden="true" />
      {t("workspace.creatives.editor.editing_dark_appearance")}
    </p>
  );
};

/**
 * The Colors card's fields, Background, Text and Border, for the appearance being edited: each overrides
 * the colour the look gives (`shown`), and a reset hands it back. A dark colour
 * needs a light one: a colour left to the look takes the light colour on screen.
 */
export const ColorFields = ({
  theme,
  shown,
  appearance,
  inherited,
  inheritedLabel,
  onChange,
}: Readonly<{
  theme: Readonly<Record<TCreativeColorKey, { light: string; dark?: string | null } | null>>;
  /** The colours on screen per appearance: what a field left to the look shows. */
  shown: Readonly<Record<TStylingAppearance, TCreativeColors>>;
  appearance: TStylingAppearance;
  /**
   * The light colours of the look without custom styles. A field left to it that shows another one was
   * fitted to the custom colours (white text on a dark background), so it says "Automatic" instead.
   */
  inherited?: TCreativeColors;
  /** What a light field left to the look says it follows: the workspace or the brand kit. */
  inheritedLabel: { value: string; reset: string };
  onChange: (patch: TColorPatch) => void;
}>) => {
  const { t } = useTranslation();
  const ids = useId();
  const isDark = appearance === "dark";
  const getColorHint = (key: TCreativeColorKey) =>
    isDark || (inherited && inherited[key] !== shown.light[key])
      ? t("workspace.creatives.editor.automatic_value")
      : inheritedLabel.value;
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
      <fieldset className="min-w-0 space-y-3">
        {colorFields.map(({ key, label }) => {
          const own = getOwnColor(theme, key, appearance);
          const shownColor = shown[appearance][key];
          const canSet = canSetColor(key);
          return (
            <OverridableField
              key={key}
              label={label}
              htmlFor={`${ids}-${key}`}
              hint={canSet ? getColorHint(key) : t("workspace.creatives.editor.set_in_light_first")}
              resetLabel={colorResetLabel}
              onReset={own !== null ? () => setColor(key, null) : undefined}>
              <ColorPicker
                id={`${ids}-${key}`}
                color={own ?? ""}
                placeholderColor={shownColor ?? undefined}
                placeholder={shownColor === null ? t("workspace.creatives.editor.no_border") : undefined}
                onChange={(value) => {
                  // The picker reports partial input too; only a full `#rrggbb` is a colour the API takes.
                  if (HEX_COLOR.test(value)) setColor(key, value.toLowerCase());
                }}
                disabled={!canSet}
              />
            </OverridableField>
          );
        })}
      </fieldset>
    </>
  );
};

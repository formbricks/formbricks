"use client";

import { useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { BRAND_PRESERVED_COLOR_KEYS } from "@formbricks/types/dark-palette";
import type { TSurveyStyling } from "@formbricks/types/surveys/types";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { STYLE_DEFAULTS } from "@/lib/styling/constants";
import {
  getAppearanceFieldName,
  getColorKey,
  getDarkDisplayColor,
  isSharedColorField,
} from "@/lib/styling/dark-mode";
import { ColorPicker } from "@/modules/ui/components/color-picker";
import { FormControl, FormDescription, FormField, FormItem, FormLabel } from "@/modules/ui/components/form";
import { useStylingAppearance } from "@/modules/ui/components/styling-appearance";
import { useColorFieldAttention } from "@/modules/ui/components/styling-fields/color-field-attention";
import type { TStylingFieldPath, TStylingForm } from "@/modules/ui/components/styling-fields/types";

interface FormColorFieldProps {
  form: TStylingForm;
  name: TStylingFieldPath<string | null | undefined>;
  label: string;
  description?: string;
  containerClass?: string;
  /** Shown when the field has no value (light mode). */
  fallbackColor?: string;
}

/**
 * A color held outside the styling form, light mode only (a brand kit's email colors). It has no label of
 * its own: the caller's label names it through `id` (an `OverridableField` with `htmlFor`).
 */
interface ValueColorFieldProps {
  value: string | null;
  onChange: (color: string) => void;
  /** The picker's input id, for the caller's `<label htmlFor>`. */
  id: string;
  /** Shown greyed while `value` is null, e.g. the color the field inherits. */
  placeholderColor?: string;
  containerClass?: string;
  /** A contrast warning's line ("3.4 : 1 on the card…"): the field gets the same amber border and line. */
  warning?: string;
}

export type ColorFieldProps = FormColorFieldProps | ValueColorFieldProps;

/**
 * A styling color picker. Bound to the styling form (`form` and `name`), or to a value of its own
 * (`value`, `onChange` and `id`, light mode only, labelled by the caller).
 */
export const ColorField = (props: Readonly<ColorFieldProps>) => {
  if ("form" in props) return <FormColorField {...props} />;
  const picker = (
    <ColorPicker
      id={props.id}
      color={props.value ?? ""}
      placeholderColor={props.placeholderColor}
      onChange={props.onChange}
      containerClass={props.containerClass ?? "w-full"}
      hasWarning={props.warning !== undefined}
    />
  );
  if (props.warning === undefined) return picker;
  return (
    <div className="space-y-1">
      {picker}
      <ContrastWarningLine message={props.warning} />
    </div>
  );
};

/** The amber line under a color field whose contrast is too low. */
const ContrastWarningLine = ({ message }: Readonly<{ message: string }>) => (
  <p className="text-xs text-amber-700">{message}</p>
);

/**
 * A styling color picker bound to `<field>.light`. In the Dark tab it edits `<field>.dark`: an
 * unset dark value shows the color respondents will see (derived, or the light value for brand
 * colors) and "Use automatic" clears an override back to it (D2, ENG-2945).
 */
const FormColorField = ({
  form,
  name,
  label,
  description,
  containerClass,
  fallbackColor,
}: Readonly<FormColorFieldProps>) => {
  const { t } = useTranslation();
  const appearance = useStylingAppearance();
  // The dark variant of a `.light` path, which the form declares beside it.
  const fieldName = getAppearanceFieldName(name, appearance) as TStylingFieldPath<string | null | undefined>;
  const isDark = fieldName !== name;
  // The brand color has one value for both appearances; the Dark tab edits it and says so.
  const isShared = appearance === "dark" && isSharedColorField(name);
  // useWatch, not watch(): the React Compiler caches a watch() call on a form passed in as a prop.
  // useWatch types its whole-form value as deep-partial; it holds the form's full values, as watch() did.
  const styling = useWatch({ control: form.control }) as TWorkspaceStyling | TSurveyStyling;
  const darkDisplayColor = isDark ? getDarkDisplayColor(styling, name) : undefined;
  // Brand colors keep their light value in dark unless overridden (D12); everything else derives.
  const isBrandColor = (BRAND_PRESERVED_COLOR_KEYS as readonly string[]).includes(getColorKey(name) ?? "");
  const attention = useColorFieldAttention(getColorKey(name));

  // A color object always needs `light` (ZStylingColor). Styling saved before a field existed can
  // lack it, so a dark edit fills the light slot with its default instead of failing validation.
  const setDarkValue = (onChange: (value: string | null) => void, value: string | null) => {
    const key = getColorKey(name);
    if (key && !form.getValues(name)) {
      const defaultLight = fallbackColor ?? STYLE_DEFAULTS[key]?.light;
      if (defaultLight) form.setValue(name, defaultLight);
    }
    onChange(value);
  };

  return (
    <FormField
      key={fieldName}
      control={form.control}
      name={fieldName}
      render={({ field }) => (
        <FormItem ref={attention.ref} className="space-y-1">
          <FormLabel>{label}</FormLabel>
          {description && <FormDescription>{description}</FormDescription>}
          <FormControl>
            <ColorPicker
              // In dark an unset field stays empty and shows the color respondents get as a placeholder,
              // so an override and an automatic color are told apart at a glance.
              // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty color falls back to the default too
              color={field.value || (isDark ? "" : fallbackColor) || ""}
              placeholderColor={isDark ? darkDisplayColor : undefined}
              onChange={(color) => (isDark ? setDarkValue(field.onChange, color) : field.onChange(color))}
              // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty class falls back to full width
              containerClass={containerClass || "w-full"}
              hasWarning={attention.message !== undefined}
            />
          </FormControl>
          {attention.message && <ContrastWarningLine message={attention.message} />}
          {isShared && (
            <p className="text-xs text-slate-500">{t("workspace.look.appearance_shared_color")}</p>
          )}
          {isDark && (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              {field.value ? (
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-slate-700"
                  onClick={() => setDarkValue(field.onChange, null)}>
                  {t("workspace.look.appearance_use_automatic")}
                </button>
              ) : (
                <span>
                  {isBrandColor
                    ? t("workspace.look.appearance_automatic_same_as_light")
                    : t("workspace.look.appearance_automatic")}
                </span>
              )}
            </div>
          )}
        </FormItem>
      )}
    />
  );
};

import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { STYLE_DEFAULTS } from "@/lib/styling/constants";

/**
 * The kit editor form's values for a saved styling: nullish entries dropped, so they don't override the
 * defaults the form starts from, and every field the editor registers given a value. Upgraded kits have
 * no `pageFont` (only new kits get `pageFont: true`); left undefined, the Font field would register a key
 * the defaults lack and the form would open dirty. Off matches the Font field's own fallback for a kit.
 */
export const toFormStyling = (styling: TWorkspaceStyling): TWorkspaceStyling => {
  const values: TWorkspaceStyling = {
    ...STYLE_DEFAULTS,
    ...Object.fromEntries(Object.entries(styling).filter(([, value]) => value != null)),
  };
  return { ...values, pageFont: values.pageFont ?? false };
};

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, sortKeys(entry)])
    );
  }
  return value;
};

/**
 * Whether two snapshots of the form's values hold the same styling, whatever order their keys are in.
 * A save settles the form only when nothing was edited while it was pending, so it compares the form
 * with the values it submitted; key order differs between snapshots, as it does from the schema's
 * parsed output.
 */
export const isSameFormStyling = (a: TWorkspaceStyling, b: TWorkspaceStyling): boolean =>
  JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));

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

import { AA_CONTRAST_RATIO, normalizeHex } from "@formbricks/types/colors";
import type { TBrandKitEmail, TBrandKitEmailColorKey, TBrandKitEmailInheritedColors } from "../email-style";
import { type TContrastShortfall, type TKitContrastSurface, measureContrast } from "./contrast";

/**
 * One email color below WCAG AA on what it sits on, in the survey style warning's shape, so its field says
 * the same "3.4 : 1 on the card" line. A color is never changed, only warned about.
 */
export type TEmailContrastWarning = TContrastShortfall & {
  key: TBrandKitEmailColorKey;
  against: Extract<TKitContrastSurface, "card" | "button" | "background">;
};

/** Each text color of an email and the color it sits on; Canvas is the "background" of the line. */
const EMAIL_CONTRAST_PAIRS: readonly {
  key: TBrandKitEmailColorKey;
  on: TBrandKitEmailColorKey;
  against: TEmailContrastWarning["against"];
}[] = [
  { key: "brandText", on: "brand", against: "button" },
  { key: "cardText", on: "cardBackground", against: "card" },
  { key: "canvasText", on: "canvasBackground", against: "background" },
  // Links in the body are Brand on the card. Links on the canvas (footer, legal lines) are Canvas text,
  // measured by the pair above.
  { key: "brand", on: "cardBackground", against: "card" },
];

/**
 * The Email tab's contrast warnings: each pair measured in the colors the email uses, a field set here or
 * else the color the last preview resolved for it (`inherited`). Text, links included, needs 4.5 : 1 as on
 * the survey tab. Inherited text colors are already made readable by the resolver, so in practice a warning
 * names a color the owner set or one that sits on a surface the owner set. Nothing to measure before the
 * first preview answers.
 */
export const getEmailContrastWarnings = (
  email: TBrandKitEmail,
  inherited: TBrandKitEmailInheritedColors | undefined
): TEmailContrastWarning[] => {
  if (!inherited) return [];
  const colorOf = (key: TBrandKitEmailColorKey): string | undefined => {
    const own = email[key];
    if (own && normalizeHex(own)) return own;
    return normalizeHex(inherited[key]) ? inherited[key] : undefined;
  };
  return EMAIL_CONTRAST_PAIRS.flatMap(({ key, on, against }) => {
    const color = colorOf(key);
    const surface = colorOf(on);
    if (!color || !surface) return [];
    const shortfall = measureContrast(color, surface, AA_CONTRAST_RATIO);
    return shortfall ? [{ key, against, ...shortfall }] : [];
  });
};

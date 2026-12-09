import { z } from "zod";
import { ZColor, ZStorageUrl } from "@formbricks/types/common";

/**
 * A brand kit's email style as stored in `BrandKit.email` (ADR 0098). It holds only what an owner set:
 * an absent or null field follows the kit's survey style, resolved each time an email is built.
 * Write-side checks (footer sanitizing and limits, the custom logo's location) sit on the write paths.
 */

/** Most visible characters of the footer text. */
export const BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH = 2000;

/** Most characters of the stored footer HTML. */
export const BRAND_KIT_EMAIL_FOOTER_HTML_MAX_LENGTH = 10000;

/** The email logo: follow the kit's survey logo, a logo of its own, or none. */
export const ZBrandKitEmailLogo = z.discriminatedUnion("type", [
  z.object({ type: z.literal("survey") }),
  z.object({ type: z.literal("custom"), url: ZStorageUrl }),
  z.object({ type: z.literal("none") }),
]);
export type TBrandKitEmailLogo = z.infer<typeof ZBrandKitEmailLogo>;

export const ZBrandKitEmailStyle = z.object({
  logo: ZBrandKitEmailLogo.nullish(),
  /** Button and links. */
  brand: ZColor.nullish(),
  /** Text on the button. */
  brandText: ZColor.nullish(),
  cardBackground: ZColor.nullish(),
  cardText: ZColor.nullish(),
  canvasBackground: ZColor.nullish(),
  /** Text around the card: footer text, the Formbricks line, legal lines. */
  canvasText: ZColor.nullish(),
  /** Sanitized HTML: bold, italic and links only. */
  footer: z.string().max(BRAND_KIT_EMAIL_FOOTER_HTML_MAX_LENGTH).nullish(),
});
export type TBrandKitEmailStyle = z.infer<typeof ZBrandKitEmailStyle>;

export const BRAND_KIT_EMAIL_COLOR_KEYS = [
  "brand",
  "brandText",
  "cardBackground",
  "cardText",
  "canvasBackground",
  "canvasText",
] as const satisfies readonly (keyof TBrandKitEmailStyle)[];
export type TBrandKitEmailColorKey = (typeof BRAND_KIT_EMAIL_COLOR_KEYS)[number];

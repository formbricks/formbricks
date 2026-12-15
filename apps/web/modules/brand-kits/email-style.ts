import { z } from "zod";
import { ZColor, ZStorageUrl } from "@formbricks/types/common";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";

/**
 * A brand kit's email style as stored in `BrandKit.email` (ADR 0099). It holds only what an owner set:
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

/**
 * The email-safe fonts an email style can use, by key: a mail client doesn't load web fonts, so a survey's
 * font never reaches emails. Stored as a key, never a font name or CSS; the server writes the stack. No font
 * (null or absent) is the reader's system font, which has no key of its own.
 */
export const BRAND_KIT_EMAIL_FONTS = [
  "arial",
  "helvetica",
  "verdana",
  "tahoma",
  "trebuchet",
  "georgia",
  "times",
  "courier",
] as const;
export const ZBrandKitEmailFont = z.enum(BRAND_KIT_EMAIL_FONTS);
export type TBrandKitEmailFont = z.infer<typeof ZBrandKitEmailFont>;

/** The reader's own font: what an email style without a font uses. */
const SYSTEM_FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji'";

/**
 * Each font's CSS stack, ending in its generic family for a client that has none of them. Names with spaces
 * take single quotes: the stack goes into a double-quoted `style` attribute.
 */
const EMAIL_FONT_STACKS: Record<TBrandKitEmailFont, string> = {
  arial: "Arial, Helvetica, sans-serif",
  helvetica: "Helvetica, Arial, sans-serif",
  verdana: "Verdana, Geneva, sans-serif",
  tahoma: "Tahoma, Verdana, Geneva, sans-serif",
  trebuchet: "'Trebuchet MS', Helvetica, sans-serif",
  georgia: "Georgia, 'Times New Roman', serif",
  times: "'Times New Roman', Times, serif",
  courier: "'Courier New', Courier, monospace",
};

/** Each font's name as the Email tab lists it; the system font's label is translated instead. */
export const EMAIL_FONT_NAMES: Record<TBrandKitEmailFont, string> = {
  arial: "Arial",
  helvetica: "Helvetica",
  verdana: "Verdana",
  tahoma: "Tahoma",
  trebuchet: "Trebuchet MS",
  georgia: "Georgia",
  times: "Times New Roman",
  courier: "Courier New",
};

/**
 * The CSS font stack of an email font. No font, or a stored value that is not a font key, is the reader's
 * system font: the stack goes into an inline style, so only a key of the fixed list picks one.
 */
export const getEmailFontStack = (font: unknown): string => {
  const parsed = ZBrandKitEmailFont.safeParse(font);
  return parsed.success ? EMAIL_FONT_STACKS[parsed.data] : SYSTEM_FONT_STACK;
};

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
  /** An email-safe font. Unlike the other fields it doesn't follow the survey style: unset is the reader's system font. */
  font: ZBrandKitEmailFont.nullish(),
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

/** The email style as the kit APIs answer it: every field named, `null` = follow the survey style. */
export type TBrandKitEmail = {
  [K in keyof TBrandKitEmailStyle]-?: NonNullable<TBrandKitEmailStyle[K]> | null;
};

const EMAIL_STYLE_KEYS = [
  "logo",
  ...BRAND_KIT_EMAIL_COLOR_KEYS,
  "footer",
  "font",
] as const satisfies readonly (keyof TBrandKitEmailStyle)[];

/**
 * A kit's stored email style with every field named. Read field by field, so a stored value that is not
 * valid (written before a check existed) follows the survey style while the kit's other fields stay.
 */
export const toBrandKitEmail = (stored: unknown): TBrandKitEmail => {
  const source = typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {};
  const shape = ZBrandKitEmailStyle.shape;
  return Object.fromEntries(
    EMAIL_STYLE_KEYS.map((key) => {
      const parsed = shape[key].safeParse(source[key]);
      return [key, parsed.success ? (parsed.data ?? null) : null];
    })
  ) as TBrandKitEmail;
};

/**
 * What the kit editor's Email tab previews and sends as a test, unsaved: the kit's survey look (its email
 * fields follow it) and its email style, every field named.
 */
export type TBrandKitEmailDraft = {
  styling: TWorkspaceStyling;
  logo: TLogo | null;
  email: TBrandKitEmail;
};

/** The color each email color field shows while it follows the survey style, as the server resolves it. */
export type TBrandKitEmailInheritedColors = Record<TBrandKitEmailColorKey, string>;

/** A PATCH of the email style: each field left out stays, `null` follows the survey style again. */
export type TBrandKitEmailPatch = Partial<TBrandKitEmail>;

/**
 * The email style a save stores: `stored` with `patch` merged in, keeping only the fields still set.
 * A `null` patch, or nothing left set, stores nothing (every field follows the survey style).
 */
export const mergeBrandKitEmail = (
  stored: unknown,
  patch: TBrandKitEmailPatch | null
): TBrandKitEmailStyle | null => {
  if (patch === null) return null;
  const merged = { ...toBrandKitEmail(stored), ...patch };
  const set: TBrandKitEmailStyle = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== null && value !== undefined)
  );
  return Object.keys(set).length > 0 ? set : null;
};

/** The named entities a sanitized footer can hold; any other `&name;` is plain text. */
const NAMED_ENTITIES = new Set(["amp", "lt", "gt", "quot", "apos", "nbsp"]);

/** The text an entity stands for; an unknown name or an invalid code point stays as written. */
const decodeEntity = (entity: string, name: string): string => {
  if (!name.startsWith("#")) return NAMED_ENTITIES.has(name.toLowerCase()) ? "_" : entity;
  const codePoint =
    name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
  return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
    ? String.fromCodePoint(codePoint)
    : entity;
};

/**
 * The text of an HTML string outside its tags: each `<` up to the next `>` is dropped, and a `<` that no
 * `>` closes is kept, as `/<[^>]*>/g` would. Only for counting or checking visible text; never a sanitizer
 * (the server's `sanitizeEmailHtml` cleans what is stored and sent).
 */
export const getHtmlTextOutsideTags = (html: string): string => {
  let text = "";
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    const close = open === -1 ? -1 : html.indexOf(">", open + 1);
    if (close === -1) return text + html.slice(index);
    text += html.slice(index, open);
    index = close + 1;
  }
  return text;
};

/**
 * How many characters of footer text a reader sees, counted as the footer editor's counter counts them
 * (ENG-7913): the JavaScript length of its text, tags dropped, entities decoded, line breaks not counted.
 * What `BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH` bounds, so a footer the editor shows within the limit is
 * never refused.
 */
export const getEmailFooterVisibleLength = (html: string): number =>
  getHtmlTextOutsideTags(html)
    .replaceAll(/[\r\n]/g, "")
    .replaceAll(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, decodeEntity).length;

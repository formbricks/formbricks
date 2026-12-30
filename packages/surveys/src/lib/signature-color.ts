import { ensureReadable, isLight, mixColor, normalizeHex } from "@/lib/color";

/** `--slate-600`, the signature color of a survey without a headline color (global.css). */
const DEFAULT_SIGNATURE_COLOR = "#475569";
const DEFAULT_CARD_COLOR = "#ffffff";

/** The color of the small print below a card, such as the branding: a softened headline color. */
export const getSignatureColor = (headlineColor: string): string =>
  mixColor(headlineColor, isLight(headlineColor) ? "#000000" : "#ffffff", 0.2);

/** The signature color, moved away from the card's color as far as WCAG AA needs. */
export const getReadableSignatureColor = (signatureColor?: string, cardColor?: string | null): string =>
  ensureReadable(
    signatureColor ?? DEFAULT_SIGNATURE_COLOR,
    cardColor && normalizeHex(cardColor) ? cardColor : DEFAULT_CARD_COLOR
  );

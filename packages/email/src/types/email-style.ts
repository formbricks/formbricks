/**
 * The look of a respondent email, resolved on the server from a brand kit and the organization's
 * respondent-email branding setting (ADR 0098, 0099). The layout, the button and the respondent templates
 * take it as props instead of Formbricks' own look; an email rendered without it looks as it always has.
 *
 * Every color is a 6-digit hex the server already resolved, and the font a stack the server wrote from a fixed
 * list, so both can go into an inline style as they are.
 */
export interface TResolvedEmailStyle {
  /** The button and the links. */
  brandColor: string;
  /** The text on the button. */
  brandTextColor: string;
  cardBackgroundColor: string;
  cardTextColor: string;
  canvasBackgroundColor: string;
  /** The text around the card: the footer text, the Formbricks line and the legal lines. */
  canvasTextColor: string;
  /** An absolute URL, or null for no logo at all. */
  logoUrl: string | null;
  /** The kit's footer text: sanitized HTML whose links already carry their inline style, or null. */
  footerHtml: string | null;
  /** The CSS font stack of the kit's email-safe font, the reader's system font by default. */
  fontFamily: string;
  /** Show the "This email was sent via Formbricks" line. */
  showFormbricksBranding: boolean;
}

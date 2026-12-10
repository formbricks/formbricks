import "server-only";
import type { TResolvedEmailStyle } from "@formbricks/email";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { DEFAULT_BRAND_COLOR } from "@/lib/brand-color";
import { getSuggestedColors } from "@/lib/styling/constants";
import { getFooterLinkStyle, getFooterLinkSurface } from "@/lib/styling/footer-link-color";
import { AA_CONTRAST_RATIO, getContrastRatio, normalizeHex } from "@/lib/utils/colors";
import { type TBrandKitEmailStyle, getEmailFontStack } from "@/modules/brand-kits/email-style";
import type { TBrandKitEmailLook } from "@/modules/brand-kits/lib/kit-look";
import type { TBrandKitSummary } from "@/modules/brand-kits/types";
import { sanitizeEmailCanvasHtml } from "@/modules/email/lib/survey-response-email";
import { resolveStorageUrl } from "@/modules/storage/utils";

/** What a kit contributes to its emails: its survey style, its logo and its email style. */
export type TEmailStyleKit = Pick<TBrandKitSummary, "styling" | "logo"> & {
  email: TBrandKitEmailStyle | null;
};

const BLACK = "#000000";
const WHITE = "#ffffff";
/** What a link survey shows behind the card without a page color (`MediaBackground`'s `bg-slate-200`). */
const SURVEY_DEFAULT_PAGE_COLOR = "#e2e8f0";

/**
 * A stored color as a 6-digit hex, or undefined. Anything else (a legacy named color, a CSS function) counts
 * as unset: every color ends up in an inline style, so only a plain hex may get there.
 */
const toHex = (color: string | null | undefined): string | undefined =>
  color ? normalizeHex(color) : undefined;

const blackOrWhiteOn = (background: string): string =>
  getContrastRatio(BLACK, background) >= getContrastRatio(WHITE, background) ? BLACK : WHITE;

/**
 * A text color the email inherits from the survey style is kept only when it reads on its resolved
 * background (WCAG AA); otherwise black or white, whichever reads. The survey's own button sits on
 * `buttonBgColor`, which can differ from `brandColor`, and an owner can set a background for emails alone.
 */
const readableInherited = (color: string | undefined, background: string): string =>
  color && getContrastRatio(color, background) >= AA_CONTRAST_RATIO ? color : blackOrWhiteOn(background);

/** The page color the survey shows, brightness applied; images and animations can't go into an email. */
const getSurveyPageColor = (styling: TWorkspaceStyling): string => {
  const background = styling.background;
  const pageColor = background?.bgType === "color" ? toHex(background.bg) : undefined;
  if (!pageColor) return SURVEY_DEFAULT_PAGE_COLOR;
  return getFooterLinkSurface({ ...styling, background: { ...background, bg: pageColor } });
};

/** The logo a kit's emails show, as an absolute URL, or null for none (a kit picker shows it too). */
export const getEmailLogoUrl = (kit: Pick<TEmailStyleKit, "email" | "styling" | "logo">): string | null => {
  const logo = kit.email?.logo;
  if (logo?.type === "none") return null;
  if (logo?.type === "custom") return resolveStorageUrl(logo.url) || null;
  // Following the survey logo: the survey shows none when its style hides it.
  if (kit.styling.isLogoHidden) return null;
  return resolveStorageUrl(kit.logo?.url) || null;
};

/**
 * Turns a brand kit and the organization's respondent-email branding setting into the props a respondent
 * email renders with (ADR 0097, 0098). Each field the owner left unset follows the kit's survey style, with
 * the survey's own fallbacks; a survey's own styling never reaches emails. Preview, test and every send use it.
 *
 * @param showFormbricksBranding The organization shows "sent via Formbricks" in respondent emails.
 */
export const resolveEmailStyle = (
  kit: TEmailStyleKit,
  showFormbricksBranding: boolean
): TResolvedEmailStyle => {
  const { styling } = kit;
  const email = kit.email ?? {};

  const surveyBrandColor = toHex(styling.brandColor?.light) ?? DEFAULT_BRAND_COLOR;
  const brandColor = toHex(email.brand) ?? surveyBrandColor;
  const brandTextColor =
    toHex(email.brandText) ?? readableInherited(toHex(styling.buttonTextColor?.light), brandColor);

  const cardBackgroundColor =
    toHex(email.cardBackground) ?? toHex(styling.cardBackgroundColor?.light) ?? WHITE;
  const cardTextColor =
    toHex(email.cardText) ??
    readableInherited(
      // Without a headline color the survey derives one from its brand (`getSuggestedColors`).
      toHex(styling.elementHeadlineColor?.light) ??
        getSuggestedColors(surveyBrandColor)["elementHeadlineColor.light"],
      cardBackgroundColor
    );

  const canvasBackgroundColor = toHex(email.canvasBackground) ?? getSurveyPageColor(styling);
  const surveyFooterLinkColor = toHex(styling.footerLinkColor?.light);
  const canvasTextColor =
    toHex(email.canvasText) ??
    readableInherited(
      surveyFooterLinkColor ??
        // What the survey's footer picks on that page color: a subtle tone that reads on it. On a mid-gray
        // its strongest pick can still fall short of AA, so it is checked like any inherited color.
        getFooterLinkStyle({
          ...styling,
          background: { bgType: "color", bg: canvasBackgroundColor, brightness: 100 },
        }).textColor,
      canvasBackgroundColor
    );

  return {
    brandColor,
    brandTextColor,
    cardBackgroundColor,
    cardTextColor,
    canvasBackgroundColor,
    canvasTextColor,
    logoUrl: getEmailLogoUrl(kit),
    // Stored sanitized; sanitized again to style its links, which sit on the canvas: Canvas text, underlined.
    footerHtml: email.footer
      ? sanitizeEmailCanvasHtml(email.footer, { brandColor, brandTextColor, canvasTextColor }) || null
      : null,
    // Its own field, not the survey's font: survey fonts are web fonts mail clients won't load.
    fontFamily: getEmailFontStack(email.font),
    showFormbricksBranding,
  };
};

/**
 * A kit's main email colors as a Send email step shows them (ENG-7915, ENG-7920), resolved as its emails are:
 * its kit picker draws them as a tiny email, and its body editor paints a link shown as a button in Brand and
 * Brand text.
 */
export const getEmailPickerLook = (kit: TEmailStyleKit): TBrandKitEmailLook => {
  const { brandColor, brandTextColor, cardBackgroundColor, canvasBackgroundColor } = resolveEmailStyle(
    kit,
    true
  );
  return {
    brand: brandColor,
    brandText: brandTextColor,
    cardBackground: cardBackgroundColor,
    canvasBackground: canvasBackgroundColor,
  };
};

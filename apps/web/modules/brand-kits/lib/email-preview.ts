import "server-only";
import { sanitizeThemeStyling } from "@formbricks/types/styling-values";
import type { TUserLocale } from "@formbricks/types/user";
import { getTranslate } from "@/lingodotdev/server";
import { sendEmail } from "@/modules/email";
import { buildWorkflowEmailHtml } from "@/modules/email/lib/survey-response-email";
import {
  BRAND_KIT_EMAIL_COLOR_KEYS,
  type TBrandKitEmailColorKey,
  type TBrandKitEmailDraft,
  type TBrandKitEmailInheritedColors,
} from "../email-style";
import { sanitizeBrandKitEmailFooter } from "./email-footer";
import { type TEmailStyleKit, resolveEmailStyle } from "./resolve-email-style";

/** Where the sample button points: a sample address, never a real survey. */
const SAMPLE_BUTTON_URL = "https://example.com";

const RESOLVED_COLOR: Record<
  TBrandKitEmailColorKey,
  keyof Pick<
    ReturnType<typeof resolveEmailStyle>,
    | "brandColor"
    | "brandTextColor"
    | "cardBackgroundColor"
    | "cardTextColor"
    | "canvasBackgroundColor"
    | "canvasTextColor"
  >
> = {
  brand: "brandColor",
  brandText: "brandTextColor",
  cardBackground: "cardBackgroundColor",
  cardText: "cardTextColor",
  canvasBackground: "canvasBackgroundColor",
  canvasText: "canvasTextColor",
};

const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/**
 * The draft as a kit the resolver takes, as a save would store it: theme values that could add CSS dropped
 * (ENG-2950), the footer sanitized to the footer's tags (`sanitizeBrandKitEmailFooter`).
 */
const toEmailStyleKit = ({ styling, logo, email }: TBrandKitEmailDraft): TEmailStyleKit => ({
  styling: sanitizeThemeStyling(styling),
  logo,
  email: { ...email, footer: email.footer ? sanitizeBrandKitEmailFooter(email.footer) : null },
});

/**
 * The color each email color field takes while it follows the survey style: the resolved style with that
 * one field unset and the draft's others kept, so a text color is the one that reads on the draft's own
 * background. What the Email tab shows in a field the owner left untouched.
 */
export const getInheritedEmailColors = (draft: TBrandKitEmailDraft): TBrandKitEmailInheritedColors => {
  const kit = toEmailStyleKit(draft);
  return Object.fromEntries(
    BRAND_KIT_EMAIL_COLOR_KEYS.map((key) => {
      const resolved = resolveEmailStyle({ ...kit, email: { ...kit.email, [key]: null } }, true);
      return [key, resolved[RESOLVED_COLOR[key]]];
    })
  ) as TBrandKitEmailInheritedColors;
};

/**
 * The kit editor's sample email (ENG-7914) in the draft's email style: a short message with one button, so
 * button and link colors show. Rendered by the same resolver and layout as every respondent email.
 */
export const renderBrandKitPreviewEmail = async ({
  draft,
  showFormbricksBranding,
  locale,
}: {
  draft: TBrandKitEmailDraft;
  showFormbricksBranding: boolean;
  locale?: TUserLocale;
}): Promise<{ subject: string; html: string }> => {
  const t = await getTranslate(locale);
  // The button is a link with the `data-button` marker, as an author writes one (ENG-7920).
  const body = [
    `<p>${escapeHtml(t("emails.brand_kit_preview_email_greeting"))}</p>`,
    `<p>${escapeHtml(t("emails.brand_kit_preview_email_text"))}</p>`,
    `<p><a data-button href="${SAMPLE_BUTTON_URL}">${escapeHtml(t("emails.brand_kit_preview_email_button"))}</a></p>`,
  ].join("");
  const html = await buildWorkflowEmailHtml({
    body,
    emailStyle: resolveEmailStyle(toEmailStyleKit(draft), showFormbricksBranding),
    locale,
  });
  return { subject: t("emails.brand_kit_preview_email_subject"), html };
};

/**
 * Emails the signed-in user the kit's sample email in the draft's style. Only ever to their own address,
 * which the caller reads from their account. Counted as a customization preview: 10 an hour per user,
 * shared with the organization's other self-addressed previews (`emailRateLimits`).
 */
export const sendBrandKitTestEmail = async ({
  draft,
  showFormbricksBranding,
  user,
  organizationId,
}: {
  draft: TBrandKitEmailDraft;
  showFormbricksBranding: boolean;
  user: { id: string; email: string; locale: TUserLocale };
  organizationId: string;
}): Promise<boolean> => {
  const { subject, html } = await renderBrandKitPreviewEmail({
    draft,
    showFormbricksBranding,
    locale: user.locale,
  });
  return sendEmail({
    emailType: "customization_preview",
    auditContext: { trigger: "user", actorUserId: user.id, organizationId },
    to: user.email,
    subject,
    html,
    rateLimit: { actorUserId: user.id },
  });
};

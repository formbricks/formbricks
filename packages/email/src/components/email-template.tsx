import { Fragment, isValidElement } from "react";
import { Body, Column, Container, Head, Html, Img, Link, Row, Section, Tailwind, Text } from "react-email";
import { cn } from "../lib/cn";
import { TEmailTemplateLegalProps } from "../types/email";
import { TResolvedEmailStyle } from "../types/email-style";
import { TFunction } from "../types/translations";

const fbLogoUrl = "https://app.formbricks.com/logo-transparent.png";
const logoLink = "https://formbricks.com?utm_source=formbricks-app&utm_medium=email&utm_campaign=email_logo";
const FORCE_LIGHT_COLOR_SCHEME = "only light";
const FORMBRICKS_FONT_STACK = "'Jost', 'Helvetica Neue', 'Segoe UI', 'Helvetica', 'sans-serif'";
/**
 * Widths are also emitted as `width` HTML attributes, in px, to match the `w-60` / `w-80` classes.
 * Tailwind compiles those classes to `rem`, and Outlook's Word rendering engine supports neither
 * `rem` nor `max-height` / `object-fit` — so without the attribute it constrains the logo not at
 * all and renders it at its natural size. An image wider than the email body cannot be centered,
 * which is why the width is part of fixing the centering rather than a separate concern.
 */
const DEFAULT_LOGO_WIDTH = 240; // w-60
const CUSTOM_LOGO_WIDTH = 320; // w-80

interface EmailTemplateProps extends TEmailTemplateLegalProps {
  readonly children: React.ReactNode;
  readonly forceLightMode?: boolean;
  readonly logoUrl?: string;
  /** The organization removed its logo: render no logo at all, not even the Formbricks fallback. */
  readonly hideLogo?: boolean;
  readonly t: TFunction;
  /**
   * A respondent email's look from its brand kit (ADR 0099). It decides the colors, the font, the logo
   * (`logoUrl` and `hideLogo` are then ignored) and the footer. Without it the email keeps Formbricks' look.
   */
  readonly emailStyle?: TResolvedEmailStyle;
}

export function EmailTemplate({
  children,
  forceLightMode = false,
  logoUrl,
  hideLogo = false,
  t,
  privacyUrl,
  imprintUrl,
  imprintAddress,
  emailStyle,
}: EmailTemplateProps): React.JSX.Element {
  // A style resolves the logo itself: its own URL, or none. It never falls back to the Formbricks logo.
  const shownLogoUrl = emailStyle ? (emailStyle.logoUrl ?? undefined) : logoUrl;
  const showLogo = emailStyle ? Boolean(emailStyle.logoUrl) : !hideLogo;
  const isDefaultLogo = !emailStyle && (!logoUrl || logoUrl === fbLogoUrl);

  return (
    <Html>
      {forceLightMode && (
        <Head>
          <meta name="color-scheme" content="only light" />
          <meta name="supported-color-schemes" content="light" />
          <style>
            {`:root {
  color-scheme: only light;
  supported-color-schemes: light;
}`}
          </style>
        </Head>
      )}
      <Tailwind>
        <Body
          // The class order sets the order of the inlined declarations: keep it, so unstyled emails stay byte-equal.
          className={cn(
            "m-0 h-full w-full justify-center",
            !emailStyle && "bg-slate-50",
            "p-6 text-center text-sm",
            !emailStyle && "text-slate-800"
          )}
          style={{
            ...(forceLightMode
              ? { backgroundColor: "#f8fafc", color: "#1e293b", colorScheme: FORCE_LIGHT_COLOR_SCHEME }
              : {}),
            ...(emailStyle
              ? { backgroundColor: emailStyle.canvasBackgroundColor, color: emailStyle.canvasTextColor }
              : {}),
            // A style's font is a stack the server wrote from its fixed list of email-safe fonts.
            fontFamily: emailStyle ? emailStyle.fontFamily : FORMBRICKS_FONT_STACK,
          }}>
          {/* The logo is centered on the wrapping cell, not on the image itself: Outlook's Word
              rendering engine ignores `margin: auto`, so `mx-auto` alone left-aligns the logo
              there. `align="center"` is an HTML attribute Word does honor, and `Column` is the
              only react-email primitive that renders a `<td>` we can put it on (`Section` keeps
              its cell bare). `mx-auto` stays for clients that honor the image's own margins. */}
          {/* Without a logo the body's padding and the card's top margin keep the header spacing. */}
          {showLogo && (
            <Row>
              <Column align="center" className="text-center">
                {isDefaultLogo ? (
                  <Link href={logoLink} target="_blank">
                    <Img
                      data-testid="default-logo-image"
                      alt="Logo"
                      className="mx-auto w-60"
                      src={fbLogoUrl}
                      width={DEFAULT_LOGO_WIDTH}
                    />
                  </Link>
                ) : (
                  <Img
                    data-testid="logo-image"
                    alt="Logo"
                    className="mx-auto max-h-[100px] w-80 object-contain"
                    src={shownLogoUrl}
                    width={CUSTOM_LOGO_WIDTH}
                  />
                )}
              </Column>
            </Row>
          )}
          <Container
            className={cn("mx-auto my-8 max-w-xl rounded-md", !emailStyle && "bg-white", "p-4 text-start")}
            style={
              emailStyle
                ? { backgroundColor: emailStyle.cardBackgroundColor, color: emailStyle.cardTextColor }
                : undefined
            }>
            {children}
          </Container>

          <EmailTemplateFooter
            t={t}
            privacyUrl={privacyUrl}
            imprintUrl={imprintUrl}
            imprintAddress={imprintAddress}
            emailStyle={emailStyle}
          />
        </Body>
      </Tailwind>
    </Html>
  );
}

/**
 * Under a style the footer runs: the kit's footer text, the Formbricks line (unless the organization switched
 * it off), the legal line, all in Canvas text, links underlined.
 *
 * The legal line (the sender's postal address, Imprint, Privacy Policy) is required in every email, against
 * spam complaints and for the imprint duty: no style and no branding switch may drop it. It is one small,
 * slightly transparent row, so it stays readable without competing with the customer's own footer.
 */
function EmailTemplateFooter({
  t,
  privacyUrl,
  imprintUrl,
  imprintAddress,
  emailStyle,
}: Readonly<Pick<EmailTemplateProps, "t" | "privacyUrl" | "imprintUrl" | "imprintAddress" | "emailStyle">>) {
  const canvasText = emailStyle ? { color: emailStyle.canvasTextColor } : undefined;
  // On the canvas a link wears Canvas text, underlined: Brand is only measured against the card (ENG-7912).
  const legalLink = emailStyle
    ? { color: emailStyle.canvasTextColor, textDecoration: "underline" as const }
    : undefined;
  const legalLineClass = cn("m-0 mt-1 text-xs font-normal opacity-70", !emailStyle && "text-slate-500");
  const legalLinkClass = cn("text-xs", !emailStyle && "text-slate-500");
  const legalParts = [
    imprintAddress && <Fragment key="address">{imprintAddress}</Fragment>,
    imprintUrl && (
      <Link
        key="imprint"
        href={imprintUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={legalLinkClass}
        style={legalLink}>
        {t("emails.imprint")}
      </Link>
    ),
    privacyUrl && (
      <Link
        key="privacy"
        href={privacyUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={legalLinkClass}
        style={legalLink}>
        {t("emails.privacy_policy")}
      </Link>
    ),
  ].filter(isValidElement);

  return (
    <Section className="mt-4 text-center text-sm">
      {/* Sanitized on the server, its links already styled (brand-kits `resolveEmailStyle`). */}
      {/* nosemgrep: javascript.react.dangerouslysetinnerhtml */}
      {emailStyle?.footerHtml ? (
        <div
          className="mb-2 text-sm"
          dir="auto"
          style={canvasText}
          dangerouslySetInnerHTML={{ __html: emailStyle.footerHtml }}
        />
      ) : null}
      {(emailStyle?.showFormbricksBranding ?? true) && (
        <Link
          className={cn("m-0 text-sm font-normal", !emailStyle && "text-slate-500")}
          style={canvasText}
          href="https://formbricks.com/?utm_source=formbricks-app&utm_medium=email&utm_campaign=email_footer_text"
          target="_blank"
          rel="noopener noreferrer">
          {t("emails.email_template_text_1")}
        </Link>
      )}
      {legalParts.length > 0 && (
        <Text className={legalLineClass} style={canvasText}>
          {legalParts.map((part, index) => (
            <Fragment key={part.key}>
              {index > 0 && " • "}
              {part}
            </Fragment>
          ))}
        </Text>
      )}
    </Section>
  );
}

export default EmailTemplate;

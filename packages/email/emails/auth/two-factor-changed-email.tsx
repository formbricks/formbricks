import { Container, Heading, Link, Text } from "react-email";
import { EmailButton } from "../../src/components/email-button";
import { EmailFooter } from "../../src/components/email-footer";
import { EmailTemplate } from "../../src/components/email-template";
import { exampleData } from "../../src/lib/example-data";
import { t as mockT } from "../../src/lib/mock-translate";
import { TEmailTemplateLegalProps } from "../../src/types/email";
import { TFunction } from "../../src/types/translations";

export type TTwoFactorChange = "enabled" | "disabled";

/**
 * The copy that differs per change. Each key is a literal `t("…")` call because the translation scanner
 * only counts those: a key built from `change`, or read from a table, would be reported as unused.
 */
const copyFor = (change: TTwoFactorChange, t: TFunction) =>
  change === "enabled"
    ? {
        heading: t("emails.two_factor_enabled_email_heading"),
        text: t("emails.two_factor_enabled_email_text"),
        notYou: t("emails.two_factor_enabled_email_not_you"),
        notYouNoReset: t("emails.two_factor_enabled_email_not_you_no_reset"),
      }
    : {
        heading: t("emails.two_factor_disabled_email_heading"),
        text: t("emails.two_factor_disabled_email_text"),
        notYou: t("emails.two_factor_disabled_email_not_you"),
        notYouNoReset: t("emails.two_factor_disabled_email_not_you_no_reset"),
      };

interface TwoFactorChangedEmailProps extends TEmailTemplateLegalProps {
  /** Whether two-factor authentication was turned on or off. */
  readonly change: TTwoFactorChange;
  /** The account profile page, which hosts the 2FA card. */
  readonly securitySettingsLink: string;
  /**
   * Where to reset the password from, for a change the reader didn't make. Absent when the instance has
   * password reset turned off: the mail then sends the reader to their administrator instead of a page that
   * sends nothing.
   */
  readonly passwordResetLink?: string;
  /** Whether the other sessions were signed out; the mail says so only when they were. */
  readonly otherSessionsSignedOut: boolean;
  readonly t?: TFunction;
}

/**
 * Sent to the account's own address when two-factor authentication is turned on or off (ENG-1825). It says
 * what changed and, when it happened, that every other session was signed out, and nothing about when, where or from which
 * device: the mail goes to whoever reads the inbox, and the account's security settings show the rest.
 */
export function TwoFactorChangedEmail({
  change,
  securitySettingsLink,
  passwordResetLink,
  otherSessionsSignedOut,
  t = mockT,
  ...legalProps
}: Readonly<TwoFactorChangedEmailProps>): React.JSX.Element {
  const copy = copyFor(change, t);
  return (
    <EmailTemplate t={t} {...legalProps}>
      <Container>
        <Heading>{copy.heading}</Heading>
        <Text className="text-sm">{copy.text}</Text>
        {otherSessionsSignedOut ? (
          <Text className="text-sm">{t("emails.two_factor_changed_email_signed_out")}</Text>
        ) : null}
        <EmailButton href={securitySettingsLink} label={t("emails.review_security_settings")} />
        {passwordResetLink ? (
          <Text className="mb-0 text-sm">
            {copy.notYou}{" "}
            <Link className="text-sm text-black underline" href={passwordResetLink}>
              {t("emails.two_factor_changed_email_reset_password")}
            </Link>
          </Text>
        ) : (
          <Text className="mb-0 text-sm">{copy.notYouNoReset}</Text>
        )}
        <EmailFooter t={t} />
      </Container>
    </EmailTemplate>
  );
}

export default function TwoFactorChangedEmailPreview(): React.JSX.Element {
  return <TwoFactorChangedEmail {...exampleData.twoFactorChangedEmail} />;
}

import { Container, Heading, Link, Text } from "react-email";
import { EmailButton } from "../../src/components/email-button";
import { EmailFooter } from "../../src/components/email-footer";
import { EmailTemplate } from "../../src/components/email-template";
import { exampleData } from "../../src/lib/example-data";
import { t as mockT } from "../../src/lib/mock-translate";
import { TEmailTemplateLegalProps } from "../../src/types/email";
import { TFunction } from "../../src/types/translations";

interface SsoRecoveryEmailProps extends TEmailTemplateLegalProps {
  /** The link to the page that offers to link the sign-in. Opening it links nothing on its own. */
  readonly recoveryLink: string;
  /** The provider's name as the login page shows it ("Google", "Microsoft", an operator's OIDC name). */
  readonly providerName: string;
  /** How long the link works, in whole minutes rounded down; 0 for under a minute. */
  readonly linkValidityInMinutes: number;
  readonly t?: TFunction;
}

const validityText = (minutes: number, t: TFunction): string => {
  if (minutes < 1) return t("emails.sso_recovery_email_validity_under_a_minute");
  if (minutes === 1) return t("emails.sso_recovery_email_validity_one_minute");
  return t("emails.sso_recovery_email_validity_minutes", { minutes: String(minutes) });
};

/**
 * Sent when someone signs in with an SSO provider on an address that already has a Formbricks account
 * (ENG-7420). It says what the link is for and names the provider, so someone who didn't start a sign-in
 * has a reason to ignore it. The generic verification mail it replaces read as a plain "verify your
 * email", and claimed a 24-hour lifetime for a link that lasts 15 minutes.
 */
export function SsoRecoveryEmail({
  recoveryLink,
  providerName,
  linkValidityInMinutes,
  t = mockT,
  ...legalProps
}: Readonly<SsoRecoveryEmailProps>): React.JSX.Element {
  const provider = { provider: providerName };
  return (
    <EmailTemplate t={t} {...legalProps}>
      <Container>
        <Heading>{t("emails.sso_recovery_email_heading", provider)}</Heading>
        <Text className="text-sm">{t("emails.sso_recovery_email_text", provider)}</Text>
        <EmailButton href={recoveryLink} label={t("emails.sso_recovery_email_open_link")} />
        <Text className="text-sm">{t("emails.verification_email_click_on_this_link")}</Text>
        <Link className="text-sm break-all text-black" href={recoveryLink}>
          {recoveryLink}
        </Link>
        <Text className="text-sm">
          {validityText(linkValidityInMinutes, t)} {t("emails.sso_recovery_email_expired", provider)}
        </Text>
        <Text className="mb-0 text-sm">{t("emails.sso_recovery_email_not_you")}</Text>
        <EmailFooter t={t} />
      </Container>
    </EmailTemplate>
  );
}

export default function SsoRecoveryEmailPreview(): React.JSX.Element {
  return <SsoRecoveryEmail {...exampleData.ssoRecoveryEmail} />;
}

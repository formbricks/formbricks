import { Container, Heading, Text } from "react-email";
import { EmailButton } from "../../src/components/email-button";
import { EmailFooter } from "../../src/components/email-footer";
import { EmailTemplate } from "../../src/components/email-template";
import { exampleData } from "../../src/lib/example-data";
import { t as mockT } from "../../src/lib/mock-translate";
import { TEmailTemplateLegalProps } from "../../src/types/email";
import { TFunction } from "../../src/types/translations";

interface SsoIdentityLinkedEmailProps extends TEmailTemplateLegalProps {
  /** The provider's name as the login page shows it. */
  readonly providerName: string;
  /** The account profile page. */
  readonly securitySettingsLink: string;
  readonly t?: TFunction;
}

/**
 * Sent after an SSO recovery links a provider to an account (ENG-7420). Adding a sign-in method is an
 * account change, announced like a password or 2FA change. A recovery that also removed the account's
 * own credentials sends `SsoRecoveryFactorsRemovedEmail` instead, which already says a single sign-on
 * sign-in happened.
 */
export function SsoIdentityLinkedEmail({
  providerName,
  securitySettingsLink,
  t = mockT,
  ...legalProps
}: Readonly<SsoIdentityLinkedEmailProps>): React.JSX.Element {
  const provider = { provider: providerName };
  return (
    <EmailTemplate t={t} {...legalProps}>
      <Container>
        <Heading>{t("emails.sso_identity_linked_email_heading", provider)}</Heading>
        <Text className="text-sm">{t("emails.sso_identity_linked_email_text", provider)}</Text>
        <EmailButton href={securitySettingsLink} label={t("emails.review_security_settings")} />
        <Text className="mb-0 text-sm">{t("emails.sso_identity_linked_email_not_you")}</Text>
        <EmailFooter t={t} />
      </Container>
    </EmailTemplate>
  );
}

export default function SsoIdentityLinkedEmailPreview(): React.JSX.Element {
  return <SsoIdentityLinkedEmail {...exampleData.ssoIdentityLinkedEmail} />;
}

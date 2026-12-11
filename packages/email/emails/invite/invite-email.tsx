import { Container, Heading, Text } from "react-email";
import { EmailButton } from "../../src/components/email-button";
import { EmailFooter } from "../../src/components/email-footer";
import { EmailTemplate } from "../../src/components/email-template";
import { exampleData } from "../../src/lib/example-data";
import { t as mockT } from "../../src/lib/mock-translate";
import { TEmailTemplateLegalProps, TEmailTemplateLogoProps } from "../../src/types/email";
import { TFunction } from "../../src/types/translations";

interface InviteEmailProps extends TEmailTemplateLegalProps, TEmailTemplateLogoProps {
  readonly inviteeName: string;
  readonly inviterName: string;
  readonly verifyLink: string;
  readonly t?: TFunction;
}

export function InviteEmail({
  inviteeName,
  inviterName,
  verifyLink,
  logoUrl,
  hideLogo,
  t = mockT,
  ...legalProps
}: InviteEmailProps): React.JSX.Element {
  return (
    <EmailTemplate logoUrl={logoUrl} hideLogo={hideLogo} t={t} {...legalProps}>
      <Container>
        <Heading>{t("emails.invite_email_heading", { inviteeName })}</Heading>
        <Text className="text-sm">{t("emails.invite_email_text", { inviterName })}</Text>
        <EmailButton href={verifyLink} label={t("emails.invite_email_button_label")} />
        <EmailFooter t={t} />
      </Container>
    </EmailTemplate>
  );
}

export default function InviteEmailPreview(): React.JSX.Element {
  return <InviteEmail {...exampleData.inviteEmail} />;
}

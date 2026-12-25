import { Container, Heading, Text } from "react-email";
import { EmailFooter } from "../../src/components/email-footer";
import { EmailTemplate } from "../../src/components/email-template";
import { exampleData } from "../../src/lib/example-data";
import { t as mockT } from "../../src/lib/mock-translate";
import { TEmailTemplateLegalProps } from "../../src/types/email";
import { TFunction } from "../../src/types/translations";

interface InviteAcceptedEmailProps extends TEmailTemplateLegalProps {
  readonly inviterName: string;
  readonly inviteeName: string;
  /** Empty when the organization's name has nothing displayable: the text then leaves it out. */
  readonly organizationName: string;
  readonly t?: TFunction;
}

export function InviteAcceptedEmail({
  inviterName,
  inviteeName,
  organizationName,
  t = mockT,
  ...legalProps
}: InviteAcceptedEmailProps): React.JSX.Element {
  return (
    <EmailTemplate t={t} {...legalProps}>
      <Container>
        <Heading>{t("emails.invite_accepted_email_heading", { inviterName })}</Heading>
        <Text className="text-sm">
          {organizationName
            ? t("emails.invite_accepted_email_text_with_organization", { inviteeName, organizationName })
            : t("emails.invite_accepted_email_text", { inviteeName })}
        </Text>
        <EmailFooter t={t} />
      </Container>
    </EmailTemplate>
  );
}

export default function InviteAcceptedEmailPreview(): React.JSX.Element {
  return <InviteAcceptedEmail {...exampleData.inviteAcceptedEmail} />;
}

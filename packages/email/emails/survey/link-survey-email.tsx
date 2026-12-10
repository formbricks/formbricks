import { Container, Heading, Text } from "react-email";
import { EmailButton } from "../../src/components/email-button";
import { EmailFooter } from "../../src/components/email-footer";
import { EmailTemplate } from "../../src/components/email-template";
import { cn } from "../../src/lib/cn";
import { exampleData } from "../../src/lib/example-data";
import { t as mockT } from "../../src/lib/mock-translate";
import { TEmailTemplateLegalProps } from "../../src/types/email";
import { TResolvedEmailStyle } from "../../src/types/email-style";
import { TFunction } from "../../src/types/translations";

interface LinkSurveyEmailProps extends TEmailTemplateLegalProps {
  readonly surveyName: string;
  readonly surveyLink: string;
  readonly logoUrl?: string;
  readonly hideLogo?: boolean;
  /** The survey's kit look. A styled verification email is a respondent email: it has no sign-off. */
  readonly emailStyle?: TResolvedEmailStyle;
  /** Without a style: show the "sent via Formbricks" line (the organization's respondent-email branding). */
  readonly showFormbricksBranding?: boolean;
  readonly t?: TFunction;
}

export function LinkSurveyEmail({
  surveyName,
  surveyLink,
  logoUrl,
  hideLogo,
  emailStyle,
  showFormbricksBranding,
  t = mockT,
  ...legalProps
}: LinkSurveyEmailProps): React.JSX.Element {
  const cardText = emailStyle ? { color: emailStyle.cardTextColor } : undefined;

  return (
    <EmailTemplate
      logoUrl={logoUrl}
      hideLogo={hideLogo}
      emailStyle={emailStyle}
      showFormbricksBranding={showFormbricksBranding}
      t={t}
      {...legalProps}>
      <Container>
        <Heading style={cardText}>{t("emails.verification_email_hey")}</Heading>
        <Text className="text-sm" style={cardText}>
          {t("emails.verification_email_thanks")}
        </Text>
        <Text className="text-sm" style={cardText}>
          {t("emails.verification_email_to_fill_survey")}
        </Text>
        <EmailButton
          href={surveyLink}
          label={t("emails.verification_email_take_survey")}
          emailStyle={emailStyle}
        />
        {surveyName ? (
          <Text className={cn("text-sm", !cardText && "text-slate-400")} style={cardText}>
            {t("emails.verification_email_survey_name")}: {surveyName}
          </Text>
        ) : null}
        {emailStyle ? null : <EmailFooter t={t} />}
      </Container>
    </EmailTemplate>
  );
}

// Default export for preview server
export default function LinkSurveyEmailPreview(): React.JSX.Element {
  return <LinkSurveyEmail {...exampleData.linkSurveyEmail} />;
}

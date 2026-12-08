import { Container, Heading, Text } from "react-email";
import { EmailTemplate } from "../../src/components/email-template";
import { exampleData } from "../../src/lib/example-data";
import { t as mockT } from "../../src/lib/mock-translate";
import { TEmailTemplateLegalProps } from "../../src/types/email";
import { TFunction } from "../../src/types/translations";

interface EmbedSurveyPreviewEmailProps extends TEmailTemplateLegalProps {
  readonly html: string;
  readonly workspaceId: string;
  readonly logoUrl?: string;
  readonly hideLogo?: boolean;
  readonly t?: TFunction;
}

export function EmbedSurveyPreviewEmail({
  html,
  workspaceId,
  logoUrl,
  hideLogo,
  t = mockT,
  ...legalProps
}: EmbedSurveyPreviewEmailProps): React.JSX.Element {
  return (
    <EmailTemplate forceLightMode logoUrl={logoUrl} hideLogo={hideLogo} t={t} {...legalProps}>
      <Container>
        <Heading>{t("emails.embed_survey_preview_email_heading")}</Heading>
        <Text className="text-sm">{t("emails.embed_survey_preview_email_text")}</Text>
        <Text className="text-sm">
          <b>{t("emails.embed_survey_preview_email_didnt_request")}</b>{" "}
          {t("emails.embed_survey_preview_email_fight_spam")}
        </Text>
        {/* Our own preview template's output (survey text goes through prepareEmailRichText), mailed to the requester. */}
        {/* nosemgrep: javascript.react.dangerouslysetinnerhtml */}
        <div className="text-sm" dangerouslySetInnerHTML={{ __html: html }} />
        <Text className="text-center text-sm text-slate-700">
          {t("emails.embed_survey_preview_email_workspace_id")}: {workspaceId}
        </Text>
      </Container>
    </EmailTemplate>
  );
}

export default function EmbedSurveyPreviewEmailPreview(): React.JSX.Element {
  const previewData = exampleData.embedSurveyPreviewEmail as {
    html: string;
    workspaceId?: string;
    environmentId?: string;
  };

  return (
    <EmbedSurveyPreviewEmail
      html={previewData.html}
      workspaceId={previewData.workspaceId ?? previewData.environmentId ?? "workspace-preview"}
    />
  );
}

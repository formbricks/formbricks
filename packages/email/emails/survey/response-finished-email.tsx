import { FileDigitIcon, FileType2Icon } from "lucide-react";
import { Column, Container, Heading, Hr, Link, Row, Section, Text } from "react-email";
import { labelEmbeddedFields } from "@formbricks/types/embedded-data-label";
import {
  getComputedEmbeddedFields,
  getIngestedEmbeddedFields,
  getIngestedStorageKeys,
} from "@formbricks/types/embedded-data-resolver";
import type { TOrganization } from "@formbricks/types/organizations";
import type { TResponse } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { EmailButton } from "../../src/components/email-button";
import { EmailTemplate } from "../../src/components/email-template";
import { renderEmailResponseValue } from "../../src/lib/email-utils";
import { exampleData } from "../../src/lib/example-data";
import { t as mockT } from "../../src/lib/mock-translate";
import { TEmailTemplateLegalProps } from "../../src/types/email";
import { ProcessedResponseElement } from "../../src/types/follow-up";
import { TFunction } from "../../src/types/translations";

// `variables` / `hiddenFields` stay in the pick as the fallback the resolver reads when a survey's
// EmbeddedData rows are not joined in; the rows themselves arrive as `embeddedFields` (ENG-1837).
type TResponseFinishedEmailSurvey = Pick<
  TSurvey,
  "id" | "name" | "variables" | "hiddenFields" | "embeddedFields"
>;

export interface ResponseFinishedEmailProps extends TEmailTemplateLegalProps {
  readonly survey: TResponseFinishedEmailSurvey;
  readonly responseCount: number;
  readonly response: TResponse;
  readonly WEBAPP_URL: string;
  readonly workspaceId: string;
  /** Only its id is read: the unsubscribe link names the organization. */
  readonly organization: Pick<TOrganization, "id">;
  readonly elements: ProcessedResponseElement[]; // Pre-processed data, not a function
  readonly logoUrl?: string;
  readonly hideLogo?: boolean;
  readonly t?: TFunction;
}

const mockGetElementResponseMapping = (survey: TResponseFinishedEmailSurvey, response: TResponse) => {
  // For preview, just return the response data as elements
  const ingestedStorageKeys = getIngestedStorageKeys(survey);
  return Object.entries(response.data)
    .filter(([key]) => !ingestedStorageKeys.includes(key))
    .map(([key, value]) => ({
      element: key,
      response: value as string | string[],
      type: TSurveyElementTypeEnum.OpenText, // Default type for preview
    }));
};

export function ResponseFinishedEmail({
  survey,
  responseCount,
  response,
  WEBAPP_URL,
  workspaceId,
  organization,
  elements,
  logoUrl,
  hideLogo,
  t = mockT,
  ...legalProps
}: ResponseFinishedEmailProps): React.JSX.Element {
  return (
    <EmailTemplate logoUrl={logoUrl} hideLogo={hideLogo} t={t} {...legalProps}>
      <Container>
        <Row>
          <Column>
            <Heading> {t("emails.survey_response_finished_email_hey")}</Heading>
            <Text className="mb-4 text-sm">
              {t("emails.survey_response_finished_email_congrats", {
                surveyName: survey.name,
              })}
            </Text>
            <Hr />
            {elements.map((e) => {
              if (!e.response) return null;
              return (
                <Row key={e.element}>
                  <Column className="w-full font-medium">
                    <Text className="mb-2 text-sm">{e.element}</Text>
                    {renderEmailResponseValue(e.response, e.type, t)}
                  </Column>
                </Row>
              );
            })}
            {getComputedEmbeddedFields(survey)
              .filter(({ link }) => {
                const variableResponse = response.variables[link.storageKey];
                if (typeof variableResponse !== "string" && typeof variableResponse !== "number") {
                  return false;
                }
                return variableResponse !== undefined;
              })
              .map(({ field, link }) => {
                const variableResponse = response.variables[link.storageKey];
                return (
                  <Row key={link.storageKey}>
                    <Column className="w-full text-sm font-medium">
                      <Text className="mb-1 flex items-center gap-2">
                        {field.dataType === "number" ? (
                          <FileDigitIcon className="h-4 w-4" />
                        ) : (
                          <FileType2Icon className="h-4 w-4" />
                        )}
                        {field.name}
                      </Text>
                      <Text className="mt-0 font-medium break-words whitespace-pre-wrap">
                        {variableResponse}
                      </Text>
                    </Column>
                  </Row>
                );
              })}
            {/* ENG-3233: shown by name, read by storage key — which stays the React key, being the
                only per-survey unique one of the two. */}
            {labelEmbeddedFields(getIngestedEmbeddedFields(survey))
              .filter(({ link }) => {
                const hiddenFieldResponse = response.data[link.storageKey];
                return hiddenFieldResponse && typeof hiddenFieldResponse === "string";
              })
              .map(({ link, label }) => {
                const hiddenFieldResponse = response.data[link.storageKey] as string;
                return (
                  <Row key={link.storageKey}>
                    <Column className="w-full font-medium">
                      <Text className="mb-2 flex items-center gap-2 text-sm">
                        {label} <EyeOffIcon />
                      </Text>
                      <Text className="mt-0 text-sm break-words whitespace-pre-wrap">
                        {hiddenFieldResponse}
                      </Text>
                    </Column>
                  </Row>
                );
              })}
            <EmailButton
              href={`${WEBAPP_URL}/workspaces/${workspaceId}/surveys/${survey.id}/responses?utm_source=email_notification&utm_medium=email&utm_content=view_responses_CTA`}
              label={
                responseCount > 1
                  ? t("emails.survey_response_finished_email_view_more_responses", {
                      responseCount: String(responseCount - 1),
                    })
                  : t("emails.survey_response_finished_email_view_survey_summary")
              }
            />
            <Hr />
            <Section className="mt-4 text-center text-sm">
              <Text className="text-sm font-medium">
                {t("emails.survey_response_finished_email_dont_want_notifications")}
              </Text>
              <Text className="mb-0">
                <Link
                  className="text-sm text-black underline"
                  href={`${WEBAPP_URL}/account/settings/notifications?type=alert&elementId=${survey.id}`}>
                  {t("emails.survey_response_finished_email_turn_off_notifications_for_this_form")}
                </Link>
              </Text>
              <Text className="mt-0">
                <Link
                  className="text-sm text-black underline"
                  href={`${WEBAPP_URL}/account/settings/notifications?type=unsubscribedOrganizationIds&elementId=${organization.id}`}>
                  {t("emails.survey_response_finished_email_turn_off_notifications_for_all_new_forms")}
                </Link>
              </Text>
            </Section>
          </Column>
        </Row>
      </Container>
    </EmailTemplate>
  );
}

function EyeOffIcon(): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="lucide lucide-eye-off h-4 w-4 rounded-lg bg-slate-200 p-1">
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="2" x2="22" y1="2" y2="22" />
    </svg>
  );
}

// Default export for preview server
export default function ResponseFinishedEmailPreview(): React.JSX.Element {
  const { survey, response, ...rest } = exampleData.responseFinishedEmail;
  const elements = mockGetElementResponseMapping(survey, response);

  return <ResponseFinishedEmail {...rest} survey={survey} response={response} elements={elements} />;
}

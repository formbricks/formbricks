import type { TSurveyEmailEmbedResource } from "@/app/api/internal/surveys/[surveyId]/email-embed/serializers";
import { buildApiUrl, getApiData, sendApiRequest } from "@/modules/api/lib/internal-api-client";

// An Email embed's calls: its email rendered from its own link, and Send preview.

type TEmailEmbedTarget = { surveyId: string; distributionId: string };

const surveyPath = (surveyId: string, resource: string) =>
  `/api/internal/surveys/${encodeURIComponent(surveyId)}/${resource}`;

export const emailEmbedKey = ({ surveyId, distributionId }: TEmailEmbedTarget) =>
  ["distributions", "email-embed", surveyId, distributionId] as const;

export const getEmailEmbed = ({ surveyId, distributionId }: TEmailEmbedTarget, signal?: AbortSignal) =>
  getApiData<TSurveyEmailEmbedResource>(
    buildApiUrl(surveyPath(surveyId, "email-embed"), { distributionId }),
    {
      signal,
    }
  );

/** Email the signed-in user the Email embed. Sends an email, so it waits as long as it takes. */
export const sendEmailEmbedPreview = ({ surveyId, distributionId }: TEmailEmbedTarget) =>
  sendApiRequest<{ emailSent: boolean }>(
    buildApiUrl(surveyPath(surveyId, "preview-emails"), { distributionId }),
    { method: "POST", timeoutMs: null }
  );

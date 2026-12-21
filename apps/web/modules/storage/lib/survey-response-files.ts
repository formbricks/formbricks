import "server-only";
import { getSurvey } from "@/lib/survey/service";
import {
  collectResponseFileUrls,
  getStorageUrlSurveyId,
  getSurveyUploadElementIds,
} from "@/modules/storage/utils";

/** The flat (pre-#8044) file keys a page of responses owns. */
const collectPageFileUrls = (
  responses: { data: unknown }[],
  uploadElementIds: ReturnType<typeof getSurveyUploadElementIds>,
  surveyId: string
): string[] =>
  responses.flatMap((response) =>
    collectResponseFileUrls(response.data, uploadElementIds, surveyId).filter(
      (fileUrl) => getStorageUrlSurveyId(fileUrl) === null
    )
  );

/**
 * Reads the flat (pre-#8044) file keys out of responses a survey delete is about to remove, for the
 * statements that delete them to queue in their own transaction (ENG-7803): a key that is only read once
 * its response is gone, or read before an update adds it, can't be queued. Returns `null` when the survey
 * has no current File upload element, as a flat key only counts under one: then there is nothing to read,
 * and the delete needs no `data` back. A survey already gone reads nothing either. Once the survey is marked
 * (`purgingAt`), no save can change its upload elements, so every statement of the delete reads by the same ones.
 */
export const getSurveyFlatFileKeyReader = async (
  surveyId: string
): Promise<((responses: { data: unknown }[]) => string[]) | null> => {
  const survey = await getSurvey(surveyId);
  if (!survey) return null;
  const uploadElementIds = getSurveyUploadElementIds(survey);
  if (uploadElementIds.fileUpload.size === 0) return null;
  return (responses) => collectPageFileUrls(responses, uploadElementIds, surveyId);
};

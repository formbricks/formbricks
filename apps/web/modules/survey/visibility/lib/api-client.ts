import { buildApiUrl, getApiData } from "@/modules/api/lib/internal-api-client";
import type {
  TSurveyCollaboratorCandidate,
  TSurveyCollaboratorSubject,
} from "@/modules/survey/visibility/types";

export const listCollaboratorCandidates = (
  surveyId: string,
  search: string,
  signal?: AbortSignal
): Promise<TSurveyCollaboratorCandidate[]> =>
  getApiData<TSurveyCollaboratorCandidate[]>(
    buildApiUrl(`/api/v3/surveys/${surveyId}/collaborator-candidates`, {
      "filter[name][contains]": search || undefined,
    }),
    { signal }
  );

/** The survey owner's teams, when the draft being activated has no collaborators yet. */
export const listSuggestedCollaborators = (
  surveyId: string,
  signal?: AbortSignal
): Promise<TSurveyCollaboratorSubject[]> =>
  getApiData<TSurveyCollaboratorSubject[]>(`/api/internal/surveys/${surveyId}/suggested-collaborators`, {
    signal,
  });

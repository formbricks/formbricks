import { z } from "zod";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { listV3SurveyCollaboratorCandidates } from "../../visibility/collaborator-candidates";
import { ZV3SurveyCollaboratorCandidatesQuery } from "../../visibility/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: z.object({ surveyId: z.cuid2() }), query: ZV3SurveyCollaboratorCandidatesQuery },
  handler: async ({ parsedInput, authentication, requestId, instance }) =>
    listV3SurveyCollaboratorCandidates({
      authentication,
      instance,
      query: parsedInput.query,
      requestId,
      surveyId: parsedInput.params.surveyId,
    }),
});

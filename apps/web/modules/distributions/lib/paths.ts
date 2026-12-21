export const getDistributionsPath = (workspaceId: string, surveyId: string) =>
  `/workspaces/${workspaceId}/surveys/${surveyId}/distributions`;

/** A distribution's page: its link, its numbers and, on a Link, its invites. */
export const getDistributionPath = (workspaceId: string, surveyId: string, distributionId: string) =>
  `${getDistributionsPath(workspaceId, surveyId)}/${distributionId}`;

/** A distribution's editor; the Link editor (ENG-8349) and the other types' screens live here. */
export const getDistributionEditPath = (workspaceId: string, surveyId: string, distributionId: string) =>
  `${getDistributionPath(workspaceId, surveyId, distributionId)}/edit`;

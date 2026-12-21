export const getDistributionsPath = (workspaceId: string, surveyId: string) =>
  `/workspaces/${workspaceId}/surveys/${surveyId}/distributions`;

/** A distribution's editor; the Link editor (ENG-8349) and the other types' screens live here. */
export const getDistributionEditPath = (workspaceId: string, surveyId: string, distributionId: string) =>
  `${getDistributionsPath(workspaceId, surveyId)}/${distributionId}/edit`;

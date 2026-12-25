import type { TDistribution } from "./api-client";

export const getDistributionsPath = (workspaceId: string, surveyId: string) =>
  `/workspaces/${workspaceId}/surveys/${surveyId}/distributions`;

/** A distribution's page: its numbers and, on a Link, its address and invites. */
export const getDistributionPath = (workspaceId: string, surveyId: string, distributionId: string) =>
  `${getDistributionsPath(workspaceId, surveyId)}/${distributionId}`;

/** A distribution's editor; the Link editor (ENG-8349) and the other types' screens live here. */
export const getDistributionEditPath = (workspaceId: string, surveyId: string, distributionId: string) =>
  `${getDistributionPath(workspaceId, surveyId, distributionId)}/edit`;

/** Where the list opens a distribution: a draft has no numbers yet, so it opens where it gets finished. */
export const getDistributionOpenPath = (
  workspaceId: string,
  { surveyId, id, status }: Pick<TDistribution, "surveyId" | "id" | "status">
) =>
  status === "draft"
    ? getDistributionEditPath(workspaceId, surveyId, id)
    : getDistributionPath(workspaceId, surveyId, id);

/** Where Back in the editor leads: the distribution's own page (ENG-8350), or from a draft the list. */
export const getDistributionEditorBackPath = (
  workspaceId: string,
  { surveyId, id, status }: Pick<TDistribution, "surveyId" | "id" | "status">
) =>
  status === "draft"
    ? getDistributionsPath(workspaceId, surveyId)
    : getDistributionPath(workspaceId, surveyId, id);

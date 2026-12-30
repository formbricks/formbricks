import type { TSurveyQuota } from "@formbricks/types/quota";
import type { TTag } from "@formbricks/types/tags";

/** A tag, quota or distribution the filter offers as a property: its id is what a rule names, its name what it shows. */
export type TResponseFilterOptionRef = { id: string; name: string };

/**
 * What the Responses / Summary filter offers beyond the survey itself: the workspace's tags, the survey's
 * quotas (when the organization has them) and distributions, and the contact attribute keys its responses
 * hold. No property's values: a property that lists seen values loads them when it is opened
 * (`/api/internal/surveys/{surveyId}/responses/filter-values`, ENG-6706).
 */
export type TResponseFilterOptionsResource = {
  tags: TResponseFilterOptionRef[];
  attributeKeys: string[];
  quotas: TResponseFilterOptionRef[];
  distributions: TResponseFilterOptionRef[];
};

const toRef = ({ id, name }: { id: string; name: string }): TResponseFilterOptionRef => ({ id, name });

export const serializeResponseFilterOptions = ({
  tags,
  attributeKeys,
  quotas,
  distributions,
}: {
  tags: TTag[];
  attributeKeys: string[];
  quotas: TSurveyQuota[];
  distributions: { id: string; name: string }[];
}): TResponseFilterOptionsResource => ({
  tags: tags.map(toRef),
  attributeKeys,
  quotas: quotas.map(toRef),
  distributions: distributions.map(toRef),
});

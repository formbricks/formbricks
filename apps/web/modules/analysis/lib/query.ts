/**
 * Query keys shared by the survey analysis pages and the response card. Never inline them: a write in one
 * component invalidates a read in another through these exact tuples.
 */
/** The filter panel's options for a survey: its tags, quotas, distributions and attribute keys. */
const filterData = (surveyId: string) => ["surveys", surveyId, "filter-data"] as const;

export const surveyAnalysisKeys = {
  filterData,
  /**
   * One search of one filter property's seen values, under `filterData` so invalidating the filter data
   * refreshes every value list too.
   */
  filterValues: (surveyId: string, property: string, search: string) =>
    [...filterData(surveyId), "values", property, search] as const,
};

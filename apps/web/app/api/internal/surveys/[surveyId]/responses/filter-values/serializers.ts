/**
 * One page of the values a survey's responses hold for one filter property: at most the requested
 * limit, and `hasMore` when the search matched more than the page holds.
 */
export type TResponseFilterValuesResource = { values: string[]; hasMore: boolean };

/**
 * Every limit of distributions, in one place (CODING_STANDARDS "Input Limits"). The name and share card
 * caps are in the contract (`CreateDistributionRequest`), so the generated schemas enforce them with a
 * 400; these are the list's page sizes, which the hand-written query parsers read.
 */

/** The list's page size over REST. */
export const DISTRIBUTIONS_LIST_DEFAULT_LIMIT = 50;
export const DISTRIBUTIONS_LIST_MAX_LIMIT = 250;

/** The list's page size over MCP: small pages, as the handbook asks. */
export const DISTRIBUTIONS_MCP_LIST_DEFAULT_LIMIT = 20;
export const DISTRIBUTIONS_MCP_LIST_MAX_LIMIT = 50;

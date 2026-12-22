import { zDistributionShareCard, zPatchDistributionRequest } from "@formbricks/api-v3-schemas";

/**
 * Every limit of distributions, in one place (CODING_STANDARDS "Input Limits"). The name and share card
 * caps are in the contract (`CreateDistributionRequest`), so the generated schemas enforce them with a
 * 400; these are the list's page sizes, which the hand-written query parsers read.
 */

/**
 * How many distributions a survey holds, the Survey link included: far above real use (a Link, QR code or
 * post per channel or event), and one list page, so every read of a survey's distributions is bounded by it
 * and a full list is one page.
 */
export const DISTRIBUTIONS_PER_SURVEY_MAX = 250;

/** The list's page size over REST. */
export const DISTRIBUTIONS_LIST_DEFAULT_LIMIT = 50;
export const DISTRIBUTIONS_LIST_MAX_LIMIT = 250;

/** The list's page size over MCP: small pages, as the handbook asks. */
export const DISTRIBUTIONS_MCP_LIST_DEFAULT_LIMIT = 20;
export const DISTRIBUTIONS_MCP_LIST_MAX_LIMIT = 50;

// The caps the contract sets on a distribution's fields, read from the generated schemas so the editor's
// inputs say what the API would refuse and can't drift from it. `?? 0` never applies: each field has a cap.
const patchShape = zPatchDistributionRequest.shape;
const shareCardShape = zDistributionShareCard.shape;

export const DISTRIBUTION_NAME_MAX = patchShape.name.unwrap().maxLength ?? 0;
export const DISTRIBUTION_SLUG_MAX = patchShape.slug.unwrap().unwrap().maxLength ?? 0;
export const DISTRIBUTION_SHARE_CARD_TITLE_MAX = shareCardShape.title.unwrap().valueType.maxLength ?? 0;
export const DISTRIBUTION_SHARE_CARD_DESCRIPTION_MAX =
  shareCardShape.description.unwrap().valueType.maxLength ?? 0;

/** Whether a PIN is one the API takes. */
export const isValidDistributionPin = (pin: string): boolean =>
  patchShape.pin.unwrap().unwrap().safeParse(pin).success;

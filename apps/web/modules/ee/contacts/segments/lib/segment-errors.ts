import { InvalidInputError } from "@formbricks/types/errors";

/**
 * The message `createSegment` and `updateSegment` refuse a title the contact directory already uses with.
 * Shared so the internal segments routes can answer that refusal as a 409 rather than a generic invalid input.
 */
export const SEGMENT_TITLE_TAKEN_ERROR_MESSAGE =
  "A segment with this title already exists in this contact directory";

/**
 * ENG-7269: a segment write whose segment changed after the caller was authorized — a survey connected, or
 * its filters changed, between the check and the write. The request was fine but the segment moved under
 * it, so the internal segment route answers 409 and the caller re-reads and retries.
 */
export class SegmentSurveysChangedError extends Error {
  constructor() {
    super("The segment changed while saving. Reload and try again.");
    this.name = "SegmentSurveysChangedError";
  }
}

/**
 * ENG-7269: the refusal for changing a private segment's filters while another segment's filters nest it
 * (only possible in data written before nesting a private segment was refused). Changing it would change
 * the audience of every survey on the nesting segment, which this survey's save may not do.
 */
export const PRIVATE_SEGMENT_NESTED_ELSEWHERE_MESSAGE =
  "This survey's targeting is used inside another segment, so changing it would change other surveys' targeting. Remove it from that segment first.";

/** ENG-7269: a reset refused because the survey's private segment is linked to other surveys too. */
export const PRIVATE_SEGMENT_SHARED_WITH_OTHER_SURVEYS_MESSAGE =
  "This survey's targeting segment is also used by other surveys, so it can't be reset here.";

/**
 * ENG-7561: a survey's own private segment is found by its title, the survey's id. Another segment holding
 * that title (a shared one, or a private one other surveys use) is not the survey's targeting, so the save
 * is refused rather than linking the survey to it.
 */
export const SURVEY_ID_TITLE_HELD_BY_OTHER_SEGMENT_MESSAGE =
  "Another segment already uses this survey's id as its title, so this survey's targeting can't be set up. Contact your organization's owner or support to resolve it.";

/**
 * ENG-7539: a segment filter rule the app refuses as a bad request (400): a new reference to a Restricted
 * survey, or a change to a rule that names surveys the caller can't see. An `InvalidInputError`, so every
 * other entry point answers it as before (the v3 segment writes: 422).
 */
export class SegmentRuleRefusedError extends InvalidInputError {
  constructor(message: string) {
    super(message);
    this.name = "SegmentRuleRefusedError";
  }
}

/** ENG-7539: the refusal for a survey-interaction filter that newly names a Restricted survey. */
export const RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE = "Restricted surveys can't be used in segments.";

/** ENG-7539: the refusal for changing a rule that names surveys the caller can't see, naming the rules. */
export const lockedSegmentRuleChangedMessage = (filterIds: readonly string[]): string =>
  `The rule ${filterIds.join(", ")} uses surveys you can't see, so you can only remove it, not change it.`;

import type { InvalidParam } from "@/app/api/v3/lib/response";
import { hasLogUnsafeCharacters } from "@/lib/utils/strings";
import { SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH } from "./limits";

/** The checks on one row of an invite create that need nothing but the row: its reference and expiry. */

export const rowPath = (index: number) => `invites[${index}]`;

/** Why an external reference is refused, or null. Refused, never trimmed: a reference is an exact key. */
const externalReferenceIssue = (reference: string, path: string): InvalidParam | null => {
  const name = `${path}.externalReference`;
  const length = Array.from(reference).length;
  if (length < 1 || length > SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH) {
    return {
      name,
      reason: `An external reference is 1 to ${SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH} characters; this one is ${length}.`,
      code: "limit_exceeded",
    };
  }
  // Control characters, line separators and bidirectional overrides: what can fake or reorder text.
  if (hasLogUnsafeCharacters(reference)) {
    return {
      name,
      reason: "An external reference can't contain control characters or bidirectional marks.",
      code: "forbidden_identifier",
    };
  }
  if (reference.trim() !== reference) {
    return {
      name,
      reason: "An external reference can't start or end with a space.",
      code: "forbidden_identifier",
    };
  }
  return null;
};

/** Why an expiry is refused, or null. */
export const expiryProblem = (expiresAt: Date, now: Date): string | null =>
  expiresAt.getTime() > now.getTime() ? null : "The expiry must be later than now.";

/** The reference's problem as an issue, or one naming the earlier row with the same reference, or null. */
export const referenceIssue = (
  reference: string,
  index: number,
  firstRowOfReference: Map<string, number>
): InvalidParam | null => {
  const path = rowPath(index);
  const problem = externalReferenceIssue(reference, path);
  if (problem) return problem;
  const first = firstRowOfReference.get(reference);
  if (first === undefined) {
    firstRowOfReference.set(reference, index);
    return null;
  }
  // Inside one call the same reference is never a retry: name both rows.
  return {
    name: `${path}.externalReference`,
    reason: `Row ${first} has the same external reference; one call can't name an occasion twice.`,
    code: "duplicate_identifier",
    conflictsWith: `${rowPath(first)}.externalReference`,
  };
};

/** Refused: a survey has one invite per external reference, and this one's is on another Link. */
export const referenceOnOtherLinkIssue = (index: number): InvalidParam => ({
  name: `${rowPath(index)}.externalReference`,
  reason:
    "Another Link of this survey has an invite with this external reference, and a survey has one invite per external reference.",
  code: "duplicate_identifier",
});

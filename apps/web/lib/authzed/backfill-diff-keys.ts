import "server-only";
import { type TAuthzedSourceRef } from "./backfill-diff-types";
import type { TAuthzedRelationship } from "./client";

/**
 * Code-unit order, deliberately not `localeCompare`.
 *
 * `localeCompare` resolves its collation from the host's default locale and available ICU data, so two
 * machines can order the same keys differently — which would undercut the very guarantee this sort
 * exists to provide.
 */
export const byCodeUnit = (left: string, right: string): number => {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
};

/** Stable identity for deduplication and ordering. Field order is fixed by the union's key order. */
/**
 * A stable identity for one source record, used to deduplicate and to diff.
 *
 * `JSON.stringify` over a literal whose keys are written in a fixed order in `toSourceRef` and
 * `toSourceRefs`. Two refs for the same record must serialize identically, so both constructors keep
 * their key order aligned — the test asserting round-trip equality of every kind is what holds that.
 */
export const sourceRefKey = (ref: TAuthzedSourceRef): string =>
  ref.kind === "feedbackDirectoryAssignment"
    ? JSON.stringify({ assignmentId: ref.assignmentId, kind: ref.kind })
    : JSON.stringify(ref);

export const relationshipKey = ({ relation, resource, subject }: TAuthzedRelationship): string =>
  JSON.stringify({ relation, resource, subject });

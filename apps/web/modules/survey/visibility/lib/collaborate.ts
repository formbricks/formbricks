import type { TSurveyVisibility } from "@formbricks/types/surveys/types";
import type { TSurveyVisibilityBlocker } from "../types";
import { classifyVisibilityError } from "./errors";
import { isEffectivelyRestricted } from "./state";

/**
 * The value the Collaborate modal shows as current. A change still in flight shows as Restricted —
 * a pending grant has not reached anyone yet, and a pending restriction already applies.
 */
export const getDisplayedVisibility = (
  state: Readonly<{ visibility: TSurveyVisibility; pending: TSurveyVisibility | null }>
): TSurveyVisibility => (isEffectivelyRestricted(state) ? "restricted" : "workspace");

/** Save is offered for a different value the server would accept right now, or for another list. */
export const canSaveVisibility = ({
  current,
  selected,
  allowedTargets,
  hasCollaboratorChanges,
}: Readonly<{
  current: TSurveyVisibility | null;
  selected: TSurveyVisibility | null;
  allowedTargets: readonly TSurveyVisibility[];
  hasCollaboratorChanges: boolean;
}>): boolean => {
  if (selected === null) return false;
  return selected === current ? hasCollaboratorChanges : allowedTargets.includes(selected);
};

/** Visible → Restricted always confirms; Restricted → Visible never does. */
export const needsRestrictConfirmation = (
  current: TSurveyVisibility | null,
  target: TSurveyVisibility
): boolean => current === "workspace" && target === "restricted";

/**
 * How a dialog reacts to a failed change:
 *
 * - `pending`: the change is stored and finishes on its own; report it as saved.
 * - `hide_controls`: the feature is off for this organization; close and hide the controls.
 * - `refetch_blockers`: a connection appeared meanwhile; reload the list of blockers.
 * - `reload`: someone else changed it meanwhile; load the current state, dropping this change.
 * - `drop_refused`: a collaborator lost their access to the workspace; take them off the list.
 * - `show_error`: anything else; toast the problem and stay open.
 */
export type TVisibilityErrorReaction =
  | "pending"
  | "hide_controls"
  | "refetch_blockers"
  | "reload"
  | "drop_refused"
  | "show_error";

export const getVisibilityErrorReaction = (error: unknown): TVisibilityErrorReaction => {
  switch (classifyVisibilityError(error)) {
    case "pending":
      return "pending";
    case "not_enabled":
      return "hide_controls";
    case "blocked":
      return "refetch_blockers";
    case "changed":
      return "reload";
    case "refused":
      return "drop_refused";
    default:
      return "show_error";
  }
};

/**
 * Who the Restricted copy names as the person who keeps access: "You" only when the viewer is known to
 * be the author (`via: "owner"`). On a workspace-visible survey everyone reads `via: "workspace"`, so the
 * author is named instead; with no author left the copy names only the organization's owners and managers.
 */
export type TRestrictedAuthor = Readonly<
  { kind: "you" } | { kind: "named"; name: string } | { kind: "unknown" }
>;

export const getRestrictedAuthor = (
  access: Readonly<{ via: string }> | null,
  ownerName: string | null
): TRestrictedAuthor => {
  if (access?.via === "owner") return { kind: "you" };
  if (ownerName) return { kind: "named", name: ownerName };
  return { kind: "unknown" };
};

export type TBlockerGroup = Readonly<{ type: TSurveyVisibilityBlocker["type"]; names: string[] }>;

const BLOCKER_TYPE_ORDER: readonly TSurveyVisibilityBlocker["type"][] = [
  "feedbackSource",
  "integration",
  "webhook",
  "workflow",
  "creative",
  "dashboard",
];

/**
 * Blockers grouped by type in a fixed order, names sorted, so the warning reads the same every time.
 * A type missing from `BLOCKER_TYPE_ORDER` is dropped, so a new blocker type must be added there.
 */
export const groupBlockersByType = (blockers: readonly TSurveyVisibilityBlocker[]): TBlockerGroup[] =>
  BLOCKER_TYPE_ORDER.map((type) => ({
    type,
    names: blockers
      .filter((blocker) => blocker.type === type)
      .map((blocker) => blocker.name)
      .sort((left, right) => left.localeCompare(right)),
  })).filter((group) => group.names.length > 0);

type TCollaborateOptionsState = Readonly<{
  blockers: readonly TSurveyVisibilityBlocker[];
  allowedTargets: readonly TSurveyVisibility[];
}>;

/**
 * Restricted is refused only because outbound connections depend on this workspace-visible survey.
 * The option then stays pickable so picking it can say which connections to remove first.
 */
const isRestrictedBlockedByConnections = (
  current: TSurveyVisibility | null,
  state: TCollaborateOptionsState
): boolean =>
  current === "workspace" && state.blockers.length > 0 && !state.allowedTargets.includes("restricted");

/**
 * Whether a Collaborate option is greyed out with "Unavailable": the server does not offer it and no
 * blocker explains why (no owner, say). The current value and a blocked Restricted stay selectable.
 */
export const isVisibilityOptionDisabled = ({
  value,
  current,
  state,
}: Readonly<{
  value: TSurveyVisibility;
  current: TSurveyVisibility | null;
  state: TCollaborateOptionsState;
}>): boolean => {
  if (value === current || state.allowedTargets.includes(value)) return false;
  return !(value === "restricted" && isRestrictedBlockedByConnections(current, state));
};

/**
 * Whether the Collaborate modal lists the blocking connections: only once the user has picked a
 * Restricted that connections hold back. Save stays off meanwhile (`canSaveVisibility`), and picking
 * Visible again hides the list.
 */
export const showBlockersInCollaborate = ({
  selected,
  current,
  state,
}: Readonly<{
  selected: TSurveyVisibility | null;
  current: TSurveyVisibility | null;
  state: TCollaborateOptionsState;
}>): boolean => selected === "restricted" && isRestrictedBlockedByConnections(current, state);

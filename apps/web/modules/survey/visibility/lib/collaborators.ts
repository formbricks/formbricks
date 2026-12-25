import type { TSurveyVisibility } from "@formbricks/types/surveys/types";
import { compareNames } from "@/lib/survey/visibility/collaborator-names";
import type { V3ApiError } from "@/modules/api/lib/v3-client";
import type {
  TSurveyCollaborator,
  TSurveyCollaboratorCandidate,
  TSurveyCollaboratorPermission,
  TSurveyCollaboratorSubject,
  TSurveyVisibilityChange,
  TSurveyVisibilityState,
} from "@/modules/survey/visibility/types";
import { getDisplayedVisibility } from "./collaborate";
import { MAX_NAMED_COLLABORATORS } from "./constants";

/** The Collaborate dialog's list of teams and people while it is being edited, before Save. */

type TCollaboratorRef = Readonly<Pick<TSurveyCollaboratorSubject, "type" | "id">>;

/** One value for a team or person, unique across both. */
export const getCollaboratorKey = ({ type, id }: TCollaboratorRef): string => `${type}:${id}`;

const TYPE_ORDER = { team: 0, user: 1 } as const;

/** Teams first, each group by name: the order the server lists them in. */
const sortCollaborators = (collaborators: readonly TSurveyCollaborator[]): TSurveyCollaborator[] =>
  [...collaborators].sort(
    (left, right) => TYPE_ORDER[left.type] - TYPE_ORDER[right.type] || compareNames(left.name, right.name)
  );

export const addCollaborator = (
  collaborators: readonly TSurveyCollaborator[],
  subject: TSurveyCollaboratorSubject,
  permission: TSurveyCollaboratorPermission
): TSurveyCollaborator[] =>
  sortCollaborators([...removeCollaborator(collaborators, subject), { ...subject, permission }]);

export const removeCollaborator = (
  collaborators: readonly TSurveyCollaborator[],
  removed: TCollaboratorRef
): TSurveyCollaborator[] =>
  collaborators.filter((entry) => getCollaboratorKey(entry) !== getCollaboratorKey(removed));

export const setCollaboratorPermission = (
  collaborators: readonly TSurveyCollaborator[],
  changed: TCollaboratorRef,
  permission: TSurveyCollaboratorPermission
): TSurveyCollaborator[] =>
  collaborators.map((entry) =>
    getCollaboratorKey(entry) === getCollaboratorKey(changed) ? { ...entry, permission } : entry
  );

/** Whether the workspace access keeps this collaborator below the level chosen for them. */
export const isCappedCollaborator = ({ permission, workspaceAccess }: TSurveyCollaborator): boolean =>
  permission === "write" && workspaceAccess === "read";

/** Whether Save has a list to send: someone joined, left or got another level. */
export const haveCollaboratorsChanged = (
  stored: readonly TSurveyCollaborator[],
  edited: readonly TSurveyCollaborator[]
): boolean => {
  if (stored.length !== edited.length) return true;
  const storedLevels = new Map(stored.map((entry) => [getCollaboratorKey(entry), entry.permission]));
  return edited.some((entry) => storedLevels.get(getCollaboratorKey(entry)) !== entry.permission);
};

export type TCandidateOption = Readonly<{
  candidate: TSurveyCollaboratorCandidate;
  /** Has a row of their own, or owns the survey. Access through a collaborating team doesn't count. */
  hasAccess: boolean;
}>;

/**
 * The add field's two groups. The team or person already picked stays in them, also once the search that
 * found them is cleared: the field shows what is picked only if it is one of its options.
 */
export const getCandidateOptions = ({
  candidates,
  collaborators,
  picked,
}: Readonly<{
  candidates: readonly TSurveyCollaboratorCandidate[];
  collaborators: readonly TSurveyCollaborator[];
  picked: TSurveyCollaboratorCandidate | null;
}>): Readonly<{ teams: TCandidateOption[]; people: TCandidateOption[] }> => {
  const isListed =
    !picked || candidates.some((entry) => getCollaboratorKey(entry) === getCollaboratorKey(picked));
  const collaboratorKeys = new Set(collaborators.map(getCollaboratorKey));
  const options = (isListed ? candidates : [...candidates, picked]).map((candidate) => ({
    candidate,
    hasAccess:
      collaboratorKeys.has(getCollaboratorKey(candidate)) ||
      (candidate.type === "user" && candidate.isSurveyOwner),
  }));
  return {
    teams: options.filter(({ candidate }) => candidate.type === "team"),
    people: options.filter(({ candidate }) => candidate.type === "user"),
  };
};

/**
 * What the dialog's list starts with: the stored one, or while a draft without collaborators is being
 * activated the suggested teams, at Write.
 */
export const getInitialCollaborators = (
  stored: TSurveyCollaborator[],
  suggested: readonly TSurveyCollaboratorSubject[] | undefined
): TSurveyCollaborator[] =>
  stored.length > 0 || !suggested
    ? stored
    : suggested.map((subject) => ({ ...subject, permission: "write" }));

/**
 * What Save sends. The version is the one the list was started from, so a change someone else made since is a
 * conflict, not overwritten.
 */
export const buildVisibilityChange = ({
  state,
  picked,
  collaborators,
  isListEdited,
  version,
  isActivation,
}: Readonly<{
  state: Pick<TSurveyVisibilityState, "collaborators" | "pending" | "visibility">;
  /** The visibility the user chose, or `null` if they left it alone. */
  picked: TSurveyVisibility | null;
  collaborators: readonly TSurveyCollaborator[];
  /** Whether the user changed the list, rather than being shown suggestions. */
  isListEdited: boolean;
  version: number;
  isActivation: boolean;
}>): TSurveyVisibilityChange => {
  const current = getDisplayedVisibility(state);
  const selected = picked ?? current;
  // An edited list is one save with the visibility, also when that is no longer Restricted. Suggested teams
  // are stored only by keeping the survey Restricted: nobody confirmed them by making it visible instead.
  const sendsList =
    (selected === "restricted" || (current === "restricted" && isListEdited)) &&
    haveCollaboratorsChanged(state.collaborators, collaborators);
  // Another list alone repeats the stored value, so a change in flight isn't called off. Activating is an
  // answer to who can see the survey: the shown Restricted is stored, or a workspace grant still in flight
  // would land against it (ENG-7365).
  const visibility = picked === null && !isActivation ? (state.pending ?? state.visibility) : selected;

  return {
    visibility,
    expectedVersion: version,
    ...(sendsList && {
      collaborators: collaborators.map(({ type, id, permission }) => ({ type, id, permission })),
    }),
  };
};

/** The sent collaborators a 422 names: `collaborators.<index>.id` points into the list as it was sent. */
export const getRefusedCollaborators = (
  error: Pick<V3ApiError, "invalid_params">,
  sent: readonly TSurveyCollaborator[]
): TSurveyCollaborator[] => {
  const indexes = new Set(
    error.invalid_params?.flatMap(({ name }) => {
      const index = /^collaborators\.(\d+)\./.exec(name)?.[1];
      return index === undefined ? [] : [Number(index)];
    })
  );
  return sent.filter((_, index) => indexes.has(index));
};

/** The collaborators a survey names in one line, as the survey list carries them. */
export type TCollaboratorNames = Readonly<{ names: readonly string[]; total: number }>;

export const getCollaboratorNames = (collaborators: readonly TSurveyCollaborator[]): TCollaboratorNames => ({
  names: collaborators.slice(0, MAX_NAMED_COLLABORATORS).map(({ name }) => name),
  total: collaborators.length,
});

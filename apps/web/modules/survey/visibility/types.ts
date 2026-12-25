import type { TSurveyVisibility } from "@formbricks/types/surveys/types";
import type { TSurveyListItemAccess } from "@/modules/survey/list/types/survey-overview";

/**
 * Client shapes of `GET` / `POST /api/v3/surveys/{surveyId}/visibility` (ENG-3282 contract §3), as
 * `app/api/v3/surveys/visibility/operations.ts` serializes them.
 */
type TSurveyVisibilityFields = {
  id: string;
  /** Enforced on this request. A change in flight is reported separately in `pending`. */
  visibility: TSurveyVisibility;
  owner: { name: string } | null;
  access: TSurveyListItemAccess;
  version: number;
  /** The value a stored change is still settling to, or `null` once enforced. */
  pending: TSurveyVisibility | null;
};

export type TSurveyCollaboratorPermission = "read" | "write";

type TSurveyCollaboratorTeam = {
  type: "team";
  id: string;
  name: string;
  memberCount: number;
  /** What the team has on the workspace. A collaborator never gets more. */
  workspaceAccess: TSurveyCollaboratorPermission;
};

type TSurveyCollaboratorUser = {
  type: "user";
  id: string;
  name: string;
  email: string;
  workspaceAccess: TSurveyCollaboratorPermission;
};

/** A team or person that is, or could be, a collaborator. */
export type TSurveyCollaboratorSubject = TSurveyCollaboratorTeam | TSurveyCollaboratorUser;

/** `permission` is the level someone chose, kept while the workspace access caps it. */
export type TSurveyCollaborator = TSurveyCollaboratorSubject & { permission: TSurveyCollaboratorPermission };

/** One entry of `GET .../collaborator-candidates`. */
export type TSurveyCollaboratorCandidate =
  | TSurveyCollaboratorTeam
  | (TSurveyCollaboratorUser & { isSurveyOwner: boolean });

/** `POST .../visibility`. With `collaborators` the list is replaced, in the same transaction. */
export type TSurveyVisibilityChange = {
  visibility: TSurveyVisibility;
  collaborators?: Pick<TSurveyCollaborator, "type" | "id" | "permission">[];
  /** The version the change was made on: another change since is a 409. */
  expectedVersion?: number;
};

/** An outbound connection that makes `restricted` refusable. */
export type TSurveyVisibilityBlocker = {
  id: string;
  name: string;
  type: "creative" | "dashboard" | "feedbackSource" | "integration" | "webhook" | "workflow";
};

export type TSurveyVisibilityState = TSurveyVisibilityFields & {
  /** Whether the viewer owns the survey. `access.via` can't say while it is visible to the workspace. */
  callerIsOwner: boolean;
  /** Teams first, each group by name. */
  collaborators: TSurveyCollaborator[];
  blockers: TSurveyVisibilityBlocker[];
  impact: { memberCount: number; responseCount: number };
  /** The values a `POST` would accept right now. */
  allowedTargets: TSurveyVisibility[];
};

export type TSurveyVisibilityChangeResult = TSurveyVisibilityFields & {
  changedAt: string | null;
  changedBy: { id: string; name: string; type: "user" } | null;
};

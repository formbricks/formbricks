import "server-only";
import type { Prisma, SurveyCollaboratorPermission } from "@formbricks/database/prisma";
import type { TAuthzedRelationship } from "./client";
import {
  SURVEY_RELATIONS,
  SURVEY_TEAM_COLLABORATOR_RELATIONS,
  SURVEY_USER_COLLABORATOR_RELATIONS,
} from "./relationship-map";
import { WORKSPACE_TEAM_OBJECT_TYPE, getWorkspaceTeamObjectId } from "./workspace-team-object";

/**
 * The relationship set a survey row implies (ENG-3282). Pure, and free of the client and PostgreSQL, so
 * the projector (`./survey`) and the read-only backfill audit derive the expected set from one place.
 */

export type TSurveyProjectionRow = Readonly<{
  id: string;
  ownerId: string | null;
  teamCollaborators: ReadonlyArray<Readonly<{ permission: SurveyCollaboratorPermission; teamId: string }>>;
  userCollaborators: ReadonlyArray<Readonly<{ permission: SurveyCollaboratorPermission; userId: string }>>;
  visibility: "restricted" | "workspace";
  visibilityVersion: number;
  workspaceId: string;
}>;

/** The facts a survey projects from. Ordered, because the projector compares two reads of them. */
export const surveyProjectionSelect = {
  id: true,
  ownerId: true,
  teamCollaborators: { select: { permission: true, teamId: true }, orderBy: { teamId: "asc" } },
  userCollaborators: { select: { permission: true, userId: true }, orderBy: { userId: "asc" } },
  visibility: true,
  visibilityVersion: true,
  workspaceId: true,
} as const satisfies Prisma.SurveySelect;

const surveyEdge = (
  surveyId: string,
  relation: string,
  subject: Readonly<{
    objectId: string;
    objectType: "user" | "workspace" | typeof WORKSPACE_TEAM_OBJECT_TYPE;
  }>
): TAuthzedRelationship => ({
  relation,
  resource: { objectId: surveyId, objectType: "survey" },
  subject,
});

/**
 * The exact relationship set a survey row implies.
 *
 * | Fact                         | Edge                                   |
 * | ---------------------------- | -------------------------------------- |
 * | always                       | `survey#workspace@workspace:W`         |
 * | owner set                    | `survey#owner@user:O`                  |
 * | `visibility = workspace`     | `survey#shared_workspace@workspace:W`  |
 * | `visibility = private`, owner | `survey#private_owner@user:O`          |
 * | each team collaborator       | `survey#reader_team@workspace_team:W/T` or `writer_team` |
 * | each member collaborator     | `survey#reader_user@user:U` or `writer_user` |
 *
 * Collaborators are written whatever the visibility (ADR-0117): each is capped by workspace access, so
 * they add nothing on a workspace-visible survey.
 *
 * Cross-tenant guard: the only workspace this can ever name is `row.workspaceId`, in a collaborating
 * team's object too. A `shared_workspace` edge to any other workspace would grant that workspace's
 * members read.
 */
export const expectedSurveyRelationships = (row: TSurveyProjectionRow): TAuthzedRelationship[] => {
  const workspace = { objectId: row.workspaceId, objectType: "workspace" } as const;
  const relationships = [surveyEdge(row.id, SURVEY_RELATIONS.workspace, workspace)];

  if (row.ownerId !== null) {
    relationships.push(
      surveyEdge(row.id, SURVEY_RELATIONS.owner, { objectId: row.ownerId, objectType: "user" })
    );
  }
  if (row.visibility === "workspace") {
    relationships.push(surveyEdge(row.id, SURVEY_RELATIONS.sharedWorkspace, workspace));
  } else if (row.ownerId !== null) {
    relationships.push(
      surveyEdge(row.id, SURVEY_RELATIONS.privateOwner, { objectId: row.ownerId, objectType: "user" })
    );
  }

  return [...relationships, ...expectedSurveyCollaboratorRelationships(row)];
};

/** The collaborator half, which a save also needs alone to remove lost access before it commits. */
export const expectedSurveyCollaboratorRelationships = (
  row: Pick<TSurveyProjectionRow, "id" | "teamCollaborators" | "userCollaborators" | "workspaceId">
): TAuthzedRelationship[] => [
  ...row.teamCollaborators.map(({ permission, teamId }) =>
    surveyEdge(row.id, SURVEY_TEAM_COLLABORATOR_RELATIONS[permission], {
      objectId: getWorkspaceTeamObjectId({ teamId, workspaceId: row.workspaceId }),
      objectType: WORKSPACE_TEAM_OBJECT_TYPE,
    })
  ),
  ...row.userCollaborators.map(({ permission, userId }) =>
    surveyEdge(row.id, SURVEY_USER_COLLABORATOR_RELATIONS[permission], {
      objectId: userId,
      objectType: "user",
    })
  ),
];

/** An edge's identity for set comparisons: relation, resource and subject, including a subject relation. */
export const surveyRelationshipKey = ({ relation, resource, subject }: TAuthzedRelationship): string =>
  JSON.stringify([
    relation,
    resource.objectType,
    resource.objectId,
    subject.objectType,
    subject.objectId,
    subject.relation ?? "",
  ]);

/**
 * Whether the graph holds exactly the edges a survey row implies, in any order: none of them missing and
 * nothing else present. A reconcile write set cannot answer this, because it touches every expected edge.
 */
export const surveyRelationshipsMatch = (
  current: ReadonlyArray<TAuthzedRelationship>,
  expected: ReadonlyArray<TAuthzedRelationship>
): boolean => {
  const currentKeys = new Set(current.map(surveyRelationshipKey));
  const expectedKeys = new Set(expected.map(surveyRelationshipKey));
  return currentKeys.size === expectedKeys.size && [...expectedKeys].every((key) => currentKeys.has(key));
};

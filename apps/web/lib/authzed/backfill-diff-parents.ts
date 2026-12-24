import "server-only";
import {
  DASHBOARD_PAGE_DASHBOARD_RELATIONS,
  ORGANIZATION_API_KEY_RELATIONS,
  PARENT_RELATION,
  SURVEY_TEAM_RELATIONS,
  SURVEY_WORKSPACE_RELATIONS,
} from "./backfill-diff-resolvers";
import { type TAuthzedParentEdge } from "./backfill-diff-types";
import type { TAuthzedRelationship } from "./client";
import { DASHBOARD_RELATIONS } from "./relationship-map";
import { WORKSPACE_TEAM_OBJECT_TYPE, parseWorkspaceTeamObjectId } from "./workspace-team-object";

/** The parent edge an observed relationship asserts, if it asserts one. */
export const toParentEdge = (relationship: TAuthzedRelationship): TAuthzedParentEdge | null => {
  const { relation, resource, subject } = relationship;

  // Two relationship shapes state the same fact — "this API key belongs to that organization" — and both
  // have to be verified against PostgreSQL:
  //
  //   api_key:K      # organization    @ organization:A    the key's own parent edge
  //   organization:A # api_key_writer  @ api_key:K         an organization-level access grant
  //
  // The second reduces to `{kind: "apiKey"}` as a source ref, which only asks "does K exist?" — true
  // whenever K exists under *any* organization. So a grant naming a foreign key read as sourced, survived
  // apply and prune, and went on granting `manage_access` over another tenant's organization. Emitting it
  // as the same edge shape routes it through the check that already validates `api_key` parents.
  if (
    resource.objectType === "organization" &&
    subject.objectType === "api_key" &&
    ORGANIZATION_API_KEY_RELATIONS.has(relation)
  ) {
    return {
      childId: subject.objectId,
      childType: "api_key",
      organizationId: resource.objectId,
      relation,
    };
  }

  if (
    resource.objectType === "survey" &&
    subject.objectType === "workspace" &&
    SURVEY_WORKSPACE_RELATIONS.has(relation)
  ) {
    return { childId: resource.objectId, childType: "survey", relation, workspaceId: subject.objectId };
  }

  if (
    resource.objectType === "survey" &&
    subject.objectType === WORKSPACE_TEAM_OBJECT_TYPE &&
    SURVEY_TEAM_RELATIONS.has(relation)
  ) {
    // A collaborating team's object names a workspace, and it must be the survey's own: a team object of
    // another workspace would let that workspace's team read this survey (ADR-0113).
    const pair = parseWorkspaceTeamObjectId(subject.objectId);
    return pair === null
      ? null
      : { childId: resource.objectId, childType: "survey", relation, workspaceId: pair.workspaceId };
  }

  if (
    resource.objectType === "dashboard" &&
    subject.objectType === "workspace" &&
    relation === DASHBOARD_RELATIONS.workspace
  ) {
    return { childId: resource.objectId, childType: "dashboard", relation, workspaceId: subject.objectId };
  }

  if (
    resource.objectType === "dashboard_page" &&
    subject.objectType === "dashboard" &&
    DASHBOARD_PAGE_DASHBOARD_RELATIONS.has(relation)
  ) {
    return {
      childId: resource.objectId,
      childType: "dashboard_page",
      dashboardId: subject.objectId,
      relation,
    };
  }

  if (relation !== PARENT_RELATION || subject.objectType !== "organization") {
    return null;
  }
  if (
    resource.objectType !== "api_key" &&
    resource.objectType !== "knowledge_graph" &&
    resource.objectType !== "knowledge_graph_organization" &&
    resource.objectType !== "brand_kit" &&
    resource.objectType !== "feedback_directory" &&
    resource.objectType !== "team" &&
    resource.objectType !== "workspace"
  ) {
    return null;
  }

  return {
    childId: resource.objectId,
    childType: resource.objectType,
    organizationId: subject.objectId,
    relation,
  };
};

import "server-only";
import { logger } from "@formbricks/logger";
import { getAuthzedClient } from "@/lib/authzed/client";
import {
  getAuthorizationSurface,
  getMcpCredentialForActor,
  getMcpGrantForActor,
  recordMcpReachConfirmed,
  recordMcpReachDenied,
} from "./context";
import type { TAuthorizationAction, TAuthorizationActor, TAuthorizationResource } from "./contract";
import { toMcpGrantSubject } from "./mcp-reach";
import { getSpicedbObjectType } from "./object-type";
import { isPermissionMissingFromSchema } from "./schema-drift";

type TMcpKnowledgeGraphResource = Extract<
  TAuthorizationResource,
  { type: "knowledgeGraph" | "knowledgeGraphOrganization" }
>;

export const isMcpKnowledgeGraphCheck = (
  actor: TAuthorizationActor,
  resource: TAuthorizationResource
): resource is TMcpKnowledgeGraphResource =>
  getAuthorizationSurface() === "mcp" &&
  actor.type === "user" &&
  (resource.type === "knowledgeGraph" || resource.type === "knowledgeGraphOrganization");

/**
 * MCP access to Knowledge Graphs: the user's own authority, intersected with the grant's reach. Graphs are
 * organization resources (ADR-0042, like contact directories): an All access grant reaches every
 * organization the user can, so the user's check alone decides; a grant that selects organizations also
 * needs `organization->mcp_reach`, which SpiceDB derives into `mcp_<permission>` on the graph. The tool
 * guard separately requires the grant's Knowledge Graphs level and refuses grants that select workspaces.
 */
export const checkMcpKnowledgeGraphPermission = async (
  actor: TAuthorizationActor,
  action: TAuthorizationAction,
  resource: TMcpKnowledgeGraphResource
): Promise<boolean> => {
  const credential = getMcpCredentialForActor(actor);
  if (!credential) {
    recordMcpReachDenied();
    return false;
  }
  const permission = action.slice(action.indexOf(".") + 1);
  const namedPermission = `mcp_${permission}`;
  const object = { objectId: resource.id, objectType: getSpicedbObjectType(resource.type) };
  if (getMcpGrantForActor(actor) === null) {
    // All access: no organization#mcp_grant relationship exists to check, by design.
    const userAllowed = await getAuthzedClient().checkPermission({
      permission,
      resource: object,
      subject: { objectId: actor.id, objectType: "user" },
    });
    recordMcpReachConfirmed();
    return userAllowed.allowed;
  }
  try {
    const [userAllowed, credentialAllowed] = await getAuthzedClient().checkPermissionBatch([
      { permission, resource: object, subject: { objectId: actor.id, objectType: "user" } },
      { permission: namedPermission, resource: object, subject: toMcpGrantSubject(credential.id) },
    ]);
    if (credentialAllowed === true) recordMcpReachConfirmed();
    else recordMcpReachDenied();
    return userAllowed === true && credentialAllowed === true;
  } catch (error) {
    if (!isPermissionMissingFromSchema(error, namedPermission)) throw error;
    recordMcpReachDenied();
    logger.warn(
      { component: "authzed", permission: namedPermission, resourceType: resource.type },
      "AuthZed schema lacks named MCP graph reach; denying until the release schema is applied"
    );
    return false;
  }
};

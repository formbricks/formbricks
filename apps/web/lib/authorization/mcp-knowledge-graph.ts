import "server-only";
import { logger } from "@formbricks/logger";
import { getAuthzedClient } from "@/lib/authzed/client";
import {
  getAuthorizationSurface,
  getMcpCredentialForActor,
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

/** Named reach intersects the current user's authority, independently of selected workspaces. */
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

import "server-only";
import { notFound } from "next/navigation";
import { getWorkspaceAuth } from "@/modules/workspaces/lib/utils";
import type { TWorkspaceAuth } from "@/modules/workspaces/types/workspace-auth";
import { getCreativesAccess } from "./access";
import { hasCreatives } from "./access-rules";

/**
 * The gate for the Creatives pages, as `getWorkflowsRouteAuth` is for Workflows. `getWorkspaceAuth`
 * sends billing members to billing and refuses anyone without access to the workspace; a workspace with
 * no Creatives is a 404, with no upgrade prompt. What a member may change then rests on their own
 * `isReadOnly`.
 */
export const getCreativesRouteAuth = async (workspaceId: string): Promise<TWorkspaceAuth> => {
  const auth = await getWorkspaceAuth(workspaceId);
  if (!hasCreatives(await getCreativesAccess({ organizationId: auth.organization.id, workspaceId }))) {
    notFound();
  }

  return auth;
};

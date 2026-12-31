import "server-only";
import { cache as reactCache } from "react";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getEnterpriseLicense } from "@/modules/ee/license-check/lib/license";
import { getCloudOrganizationEntitlementsContext } from "./cloud-provider";
import { getSelfHostedOrganizationEntitlementsContext, selfHostedEntitlements } from "./self-hosted-provider";
import type { TOrganizationEntitlementsContext } from "./types";

export const getOrganizationEntitlementsContext = reactCache(
  async (organizationId: string): Promise<TOrganizationEntitlementsContext> => {
    if (IS_FORMBRICKS_CLOUD) {
      return getCloudOrganizationEntitlementsContext(organizationId);
    }

    return getSelfHostedOrganizationEntitlementsContext(organizationId);
  }
);

/** A workspace read from the database has a required organization FK. Self-hosted only
 * needs that existence check and the instance license. Cloud still needs billing sync. */
export const getWorkspaceEntitlementsContext = async (workspace: {
  organizationId: string;
}): Promise<TOrganizationEntitlementsContext> =>
  IS_FORMBRICKS_CLOUD
    ? getCloudOrganizationEntitlementsContext(workspace.organizationId)
    : selfHostedEntitlements(workspace.organizationId, await getEnterpriseLicense());

import "server-only";
import { notFound } from "next/navigation";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { getFeatureAccess } from "./feature-access";
import type { TFeature } from "./feature-access-types";

/**
 * The guard of a module's route-group layout: a Hidden feature's pages answer not found (ADR 0102).
 * Only pages: API v3 and MCP keep their not-entitled errors. An Upsell feature's pages still render,
 * so they can make the offer.
 */
export const notFoundWhenFeatureHidden = async (workspaceId: string, feature: TFeature): Promise<void> => {
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);
  if ((await getFeatureAccess(organizationId, feature)) === "hidden") notFound();
};

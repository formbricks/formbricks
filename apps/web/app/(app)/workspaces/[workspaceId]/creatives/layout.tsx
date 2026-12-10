import { notFound } from "next/navigation";
import { type ReactNode } from "react";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { getCreativesAccess } from "@/modules/ee/creatives/lib/access";
import { CreativesQueryClientProvider } from "./query-client-provider";

/**
 * Creatives answer not found when the workspace has no Creatives access (ADR 0098). That reads the
 * Creatives access level, not the access map: the self-hosted wind-down keeps the read-only pages while
 * the workspace still has creatives, whatever the license says (ADR 0096, E18).
 */
const CreativesLayout = async ({
  params,
  children,
}: Readonly<{ params: Promise<{ workspaceId: string }>; children: ReactNode }>) => {
  const { workspaceId } = await params;
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);
  if ((await getCreativesAccess({ organizationId, workspaceId })) === "none") notFound();

  return <CreativesQueryClientProvider>{children}</CreativesQueryClientProvider>;
};

export default CreativesLayout;

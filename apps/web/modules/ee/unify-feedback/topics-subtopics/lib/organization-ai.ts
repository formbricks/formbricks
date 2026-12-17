import "server-only";
import { prisma } from "@formbricks/database";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { env } from "@/lib/env";
import { getIsTopicLabelingEnabled } from "./entitlement";

/** Read the current opt-in directly; a cached organization must not authorize new compute. */
export async function isTopicOrganizationAIEnabled(organizationId: string): Promise<boolean> {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { isAISmartToolsEnabled: true },
  });
  return organization?.isAISmartToolsEnabled === true;
}

export async function requireTopicOrganizationAI(
  organizationId: string,
  params: { requestId: string; instance?: string }
): Promise<Response | null> {
  return (await isTopicOrganizationAIEnabled(organizationId))
    ? null
    : problemForbidden(
        params.requestId,
        "AI is turned off for this organization. An organization owner or manager can enable it in organization settings.",
        params.instance
      );
}

/** Topic-only installations configure their provider in Hub, independently of survey Smart Tools. */
export async function isTopicOrganizationAIConfigured(organizationId: string): Promise<boolean> {
  return Boolean(env.TAXONOMY_ORGANIZATION_POLICY_TOKEN) && (await getIsTopicLabelingEnabled(organizationId));
}

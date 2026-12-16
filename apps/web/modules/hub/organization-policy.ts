import "server-only";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { constantTimeEqual } from "@/lib/crypto";
import { getIsFeedbackDirectoriesEnabled } from "@/modules/ee/license-check/lib/utils";

const ZPolicyQuery = z.strictObject({ tenant_id: ZId });
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** Versioned machine callback. Authenticate before looking up any dataset or organization. */
export async function getTopicOrganizationPolicy(
  request: Request,
  token: string | undefined
): Promise<Response> {
  if (!token) return Response.json({ error: "Policy service unavailable" }, { status: 503, headers });
  if (!constantTimeEqual(request.headers.get("authorization") ?? "", `Bearer ${token}`))
    return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  const parsed = ZPolicyQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return Response.json({ error: "Invalid dataset" }, { status: 400, headers });
  try {
    const tenantId = parsed.data.tenant_id;
    const dataset = await prisma.feedbackDirectory.findUnique({
      where: { id: tenantId, isArchived: false },
      select: { organizationId: true, organization: { select: { isAISmartToolsEnabled: true } } },
    });
    // 6.2 Topics uses the existing feedback-directories entitlement, as its UI does.
    const enabled = Boolean(
      dataset?.organization.isAISmartToolsEnabled &&
      (await getIsFeedbackDirectoriesEnabled(dataset.organizationId))
    );
    return Response.json({ tenant_id: tenantId, enabled }, { headers });
  } catch (error) {
    logger.error(
      { name: error instanceof Error ? error.name : "UnknownError" },
      "Could not read the current Topic organization policy"
    );
    return Response.json({ error: "Policy service unavailable" }, { status: 503, headers });
  }
}

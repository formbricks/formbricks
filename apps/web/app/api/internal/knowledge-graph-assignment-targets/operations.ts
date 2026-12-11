import "server-only";
import { prisma } from "@formbricks/database";
import { requireOrgActionAccess } from "@/app/api/internal/lib/organization-access";
import { problemForbidden, problemUnauthorized, successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getIsTopicLabelingEnabled } from "@/modules/ee/unify-feedback/topics-subtopics/lib/entitlement";
import type { TKnowledgeGraphAssignmentTargetsQuery } from "./schemas";

const PAGE_SIZE = 20;

/** Bounded metadata for the app's group picker; the separate preview resolves the complete affected set. */
export const listKnowledgeGraphAssignmentTargetsOperation = async (
  params: TKnowledgeGraphAssignmentTargetsQuery & {
    authentication: TV3Authentication;
    requestId: string;
    instance?: string;
  }
) => {
  if (
    !params.authentication ||
    !("user" in params.authentication) ||
    "mcpCredential" in params.authentication
  ) {
    return problemUnauthorized(params.requestId, "Session required", params.instance);
  }
  const access = await requireOrgActionAccess({ ...params, action: "organization.manage" });
  if (access instanceof Response) return access;
  if (!(await getIsTopicLabelingEnabled(access.organizationId))) {
    return problemForbidden(
      params.requestId,
      "Topic labeling requires Feedback Datasets and the Topic labeling add-on",
      params.instance
    );
  }
  const query = {
    where: {
      organizationId: access.organizationId,
      ...(params.after ? { id: { gt: params.after } } : {}),
      ...(params.search ? { name: { contains: params.search, mode: "insensitive" as const } } : {}),
    },
    select: { id: true, name: true } as const,
    orderBy: { id: "asc" } as const,
    take: PAGE_SIZE + 1,
  };
  const rows =
    params.type === "workspace"
      ? await prisma.workspace.findMany(query)
      : await prisma.feedbackDirectory.findMany(query);
  const items = rows.slice(0, PAGE_SIZE);
  return successResponse(
    {
      items,
      nextCursor: rows.length > PAGE_SIZE ? items.at(-1)!.id : null,
    },
    { requestId: params.requestId }
  );
};

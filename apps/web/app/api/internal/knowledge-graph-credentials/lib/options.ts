import "server-only";
import type { z } from "zod";
import { prisma } from "@formbricks/database";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { authorizeKnowledgeGraphCredentialIssuer } from "./operations";
import type { ZGraphCredentialOptionsQuery } from "./schemas";

const PAGE_SIZE = 20;

export const listKnowledgeGraphCredentialOptionsOperation = async (
  params: z.infer<typeof ZGraphCredentialOptionsQuery> & {
    authentication: TV3Authentication;
    requestId: string;
    instance?: string;
  }
) => {
  const access = await authorizeKnowledgeGraphCredentialIssuer(params);
  if (access instanceof Response) return access;
  if (params.type === "apiKey") {
    const rows = await prisma.apiKey.findMany({
      where: {
        organizationId: access.organizationId,
        ...(params.after ? { id: { gt: params.after } } : {}),
        ...(params.search ? { label: { contains: params.search, mode: "insensitive" } } : {}),
      },
      select: { id: true, label: true },
      orderBy: { id: "asc" },
      take: PAGE_SIZE + 1,
    });
    const items = rows.slice(0, PAGE_SIZE).map(({ id, label }) => ({ id, name: label }));
    return successResponse(
      { items, nextCursor: rows.length > PAGE_SIZE ? items.at(-1)!.id : null },
      { requestId: params.requestId }
    );
  }
  const rows = await prisma.mcpGrant.findMany({
    where: {
      userId: access.userId,
      ...(params.after ? { id: { gt: params.after } } : {}),
      ...(params.search
        ? {
            client: {
              OR: [
                { name: { contains: params.search, mode: "insensitive" as const } },
                { clientId: { contains: params.search, mode: "insensitive" as const } },
              ],
            },
          }
        : {}),
    },
    select: { id: true, clientId: true, client: { select: { name: true } } },
    orderBy: { id: "asc" },
    take: PAGE_SIZE + 1,
  });
  const items = rows
    .slice(0, PAGE_SIZE)
    .map((row) => ({ id: row.id, name: row.client.name?.trim() || row.clientId }));
  return successResponse(
    { items, nextCursor: rows.length > PAGE_SIZE ? items.at(-1)!.id : null },
    { requestId: params.requestId }
  );
};

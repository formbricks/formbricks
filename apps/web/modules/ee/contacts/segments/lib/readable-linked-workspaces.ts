import "server-only";
import { prisma } from "@formbricks/database";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";

/**
 * The workspaces linked to `directoryId` that `userId` can read, sorted: the scope a shared segment's
 * surveys are listed in for that user, the one the directory's segment list reads (ADR 0096). Kept apart
 * from `contact-directory.ts`, which most contact code loads, so the authorization graph loads only here.
 */
export const getUserReadableLinkedWorkspaceIds = async (
  userId: string,
  directoryId: string
): Promise<string[]> => {
  const readable = await lookupAuthorizedWorkspaceIdsAmong(
    { type: "user", id: userId },
    "read",
    prisma.workspace
      .findMany({ where: { contactDirectoryId: directoryId }, select: { id: true } })
      .then((rows) => rows.map(({ id }) => id))
  );
  return readable.toSorted((a, b) => Number(a > b) - Number(a < b));
};

import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import type { TUserNotificationSettings } from "@formbricks/types/user";

// Serialize switches and automatic subscriptions without blocking survey inserts' key-share locks.
export const lockUserNotificationSettings = async (tx: Prisma.TransactionClient, userId: string) => {
  const [user] = await tx.$queryRaw<{ notificationSettings: Partial<TUserNotificationSettings> | null }[]>`
    SELECT "notificationSettings" FROM "User" WHERE id = ${userId} AND "isActive" = true FOR NO KEY UPDATE
  `;
  return user ?? null;
};

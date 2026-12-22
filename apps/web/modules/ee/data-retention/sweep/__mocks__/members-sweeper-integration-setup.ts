import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { revokeUserSessionsExcept } from "@/modules/auth/lib/session-revocation";
import { sendMemberRetentionNoticeEmail } from "@/modules/email";

export const DAY = 24 * 60 * 60 * 1000;

export const ago = (days: number) => new Date(Date.now() - days * DAY);

export const WARN = 30;

export const PERIOD = 365;

export let organizationId: string;

export const addMember = async (
  email: string,
  role: "owner" | "manager" | "member",
  {
    lastActiveAt,
    org = organizationId,
    // Accounts predate the policy unless a test says otherwise: a sign-in can't come before creation.
    createdAt = ago(2000),
  }: { lastActiveAt: Date | null; org?: string; createdAt?: Date }
) => {
  const user = await prisma.user.create({ data: { name: email, email, lastActiveAt, createdAt } });
  await prisma.membership.create({ data: { userId: user.id, organizationId: org, role, accepted: true } });
  return user.id;
};

export const ageNotice = (userId: string, days: number) =>
  prisma.retentionNotice.update({
    where: { userId_organizationId_entity: { userId, organizationId, entity: "members" } },
    data: { sentAt: ago(days), deliveredAt: ago(days) },
  });

export const resetMembersSweeperMocks = async () => {
  vi.clearAllMocks();
  await resetDb();
  vi.mocked(sendMemberRetentionNoticeEmail).mockResolvedValue(true);
  vi.mocked(revokeUserSessionsExcept).mockResolvedValue(0);
  organizationId = (await prisma.organization.create({ data: { name: "Acme" } })).id;
  await prisma.retentionPolicy.create({
    data: {
      organizationId,
      entity: "members",
      enabled: true,
      enabledAt: ago(1000),
      warnDays: WARN,
      periodDays: PERIOD,
    },
  });
  await addMember("boss@example.com", "owner", { lastActiveAt: ago(1) });
};

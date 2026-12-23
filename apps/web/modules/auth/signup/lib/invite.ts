import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError } from "@formbricks/types/errors";
import { verifyInviteToken } from "@/lib/jwt";
import { createMembership } from "@/lib/membership/service";
import { createTeamMembership } from "@/modules/auth/signup/lib/team";
import { InviteWithCreator } from "@/modules/auth/signup/types/invites";
import {
  copyInviteAttributeValuesToMembership,
  readInviteAttributeValues,
} from "@/modules/ee/member-attributes/lib/service";

/** Thrown inside the acceptance transaction to roll it back: the invite was spent, or expired, since it was checked. */
export class InviteNoLongerValidError extends Error {}

type TInviteRef = Pick<InviteWithCreator, "id" | "organizationId">;

/** What a spent invite grants, as it stood when it was spent. */
export type TSpentInvite = TInviteRef &
  Pick<InviteWithCreator, "role" | "teamIds"> & {
    attributeValues: Awaited<ReturnType<typeof readInviteAttributeValues>>;
  };

/**
 * Spends an invite on the caller's transaction and returns what it grants. The row is locked before
 * anything is read, so the role, teams and Member attribute values are those of the version that is
 * deleted, never those of one an administrator has edited since the caller looked it up. Throws
 * `InviteNoLongerValidError`, which rolls the caller back, when the invite was spent or expired since it
 * was checked.
 */
export const spendInvite = async (
  tx: Prisma.TransactionClient,
  { id, organizationId }: TInviteRef
): Promise<TSpentInvite> => {
  // Takes the row lock.
  const attributeValues = await readInviteAttributeValues({ inviteId: id, organizationId }, tx);
  const grant = await tx.invite.findUnique({
    where: { id, organizationId },
    select: { role: true, teamIds: true },
  });
  const spent = await tx.invite.deleteMany({
    where: { id, organizationId, expiresAt: { gt: new Date() } },
  });
  if (!grant || spent.count === 0) throw new InviteNoLongerValidError();
  return { id, organizationId, ...grant, attributeValues };
};

/**
 * Writes what a spent invite grants besides the role, onto the membership the caller just created: its
 * teams and its Member attribute values. `role` is the membership's, which decides the role in each team.
 * Returns the teams written, for the caller to project after the commit.
 */
export const applyInviteGrants = async (
  tx: Prisma.TransactionClient,
  {
    invite,
    userId,
    role,
  }: {
    invite: TSpentInvite;
    userId: string;
    role: InviteWithCreator["role"];
  }
): Promise<string[]> => {
  const { id, organizationId, teamIds, attributeValues } = invite;
  const grantedTeamIds =
    teamIds.length > 0
      ? await createTeamMembership({ organizationId, role, teamIds }, userId, {
          projection: "deferred",
          transaction: tx,
        })
      : [];
  await copyInviteAttributeValuesToMembership({
    inviteId: id,
    organizationId,
    userId,
    values: attributeValues,
    transaction: tx,
  });
  return grantedTeamIds;
};

/**
 * Whether the invite still exists, for a caller that cannot tell if its own transaction spent it. Waits for
 * the row lock, so a commit still in progress is settled before this answers.
 */
export const isInviteUnspent = async (
  tx: Prisma.TransactionClient,
  { id, organizationId }: TInviteRef
): Promise<boolean> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Invite"
    WHERE "id" = ${id} AND "organizationId" = ${organizationId}
    FOR UPDATE
  `;
  return rows.length > 0;
};

/**
 * A sign-up's invite acceptance, all or nothing. The invite row is locked and what it grants read first, so
 * a concurrent write to the invite or its Member attribute values either commits before the read or waits
 * and then finds the invite spent. The invite is then spent (spending it deletes its values),
 * conditioned on still existing and not having expired, and the membership, team memberships and copied
 * values are written on the same transaction, so a bulk write to the new membership can only follow the
 * copy, never be overtaken by it (ENG-7468).
 *
 * SpiceDB is not touched here: the caller projects the membership and the returned teams after the commit.
 */
export const acceptInviteInTransaction = (
  { id, organizationId }: TInviteRef,
  userId: string
): Promise<{ teamIds: string[] }> =>
  prisma.$transaction(async (tx) => {
    const invite = await spendInvite(tx, { id, organizationId });
    await createMembership(
      organizationId,
      userId,
      { accepted: true, role: invite.role },
      { projection: "deferred", transaction: tx }
    );
    const teamIds = await applyInviteGrants(tx, { invite, userId, role: invite.role });
    return { teamIds };
  });

export const getInvite = reactCache(async (inviteId: string): Promise<InviteWithCreator | null> => {
  try {
    const invite = await prisma.invite.findUnique({
      where: {
        id: inviteId,
      },
      select: {
        id: true,
        organizationId: true,
        role: true,
        teamIds: true,
        creator: {
          select: {
            name: true,
            email: true,
            locale: true,
          },
        },
      },
    });

    return invite;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }
    throw new DatabaseError(error instanceof Error ? error.message : "Unknown error occurred");
  }
});

export const getIsValidInviteToken = reactCache(async (inviteId: string): Promise<boolean> => {
  try {
    const invite = await prisma.invite.findUnique({
      where: { id: inviteId },
    });
    if (!invite) {
      return false;
    }
    if (!invite.expiresAt || isNaN(invite.expiresAt.getTime())) {
      logger.error(
        {
          inviteId,
          expiresAt: invite.expiresAt,
        },
        "SSO: Invite token expired"
      );
      return false;
    }
    if (invite.expiresAt < new Date()) {
      logger.error(
        {
          inviteId,
          expiresAt: invite.expiresAt,
        },
        "SSO: Invite token expired"
      );
      return false;
    }
    return true;
  } catch (err) {
    logger.error(err, "Error getting invite");
    return false;
  }
});

/** Outcome of matching an invite token to the address being registered. */
export type InviteMatch =
  | "valid"
  | "missing"
  | "email_mismatch"
  | "invalid_or_expired"
  | "verification_error";

/**
 * Resolve whether `inviteToken` is a valid, non-expired invite whose email matches `email`
 * (case-insensitive on both sides). Shared by the personal-email sign-up gate on the credentials and
 * SSO paths so the two can't diverge on case or validation logic. Fails closed and logs a verification
 * error, so a transient failure is observable rather than silently indistinguishable from a bad token.
 * The discriminated result lets the SSO gate map to its granular reject reasons while the credentials
 * gate just checks for `"valid"`.
 */
export const resolveInviteMatch = async (
  inviteToken: string | undefined,
  email: string
): Promise<InviteMatch> => {
  if (!inviteToken) return "missing";
  try {
    const { inviteId, email: invitedEmail } = verifyInviteToken(inviteToken);
    if (invitedEmail.trim().toLowerCase() !== email.trim().toLowerCase()) return "email_mismatch";
    return (await getIsValidInviteToken(inviteId)) ? "valid" : "invalid_or_expired";
  } catch (error) {
    logger.warn(error, "Invite token verification failed during sign-up domain check");
    return "verification_error";
  }
};

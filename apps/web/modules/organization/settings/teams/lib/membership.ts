import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { isTransactionConflictError } from "@formbricks/database/errors";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZOptionalNumber, ZString } from "@formbricks/types/common";
import { DatabaseError, UnknownError, ValidationError } from "@formbricks/types/errors";
import { TMember, TMembership } from "@formbricks/types/memberships";
import { MCP_GRANT_REVOKE_TRANSACTION_TIMEOUT_MS } from "@/lib/authzed/mcp-grant-timeouts";
import { reconcileOrganizationMembership } from "@/lib/authzed/organization-membership";
import { runPostCommitProjection } from "@/lib/authzed/projection-boundary";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { ITEMS_PER_PAGE } from "@/lib/constants";
import { hasOnlyDashboardViewerRoles } from "@/lib/membership/dashboard-viewer";
import { lockUserActiveState } from "@/lib/user/reactivation";
import { escapeLikePattern } from "@/lib/utils/like-pattern";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";
import { finishRevokedMcpGrants, revokeAllUserOAuthGrants } from "@/modules/auth/lib/mcp-grant-revocation";
import { TOrganizationMember } from "@/modules/ee/teams/team-list/types/team";
import type { TMcpGrantAuditRecord } from "@/modules/mcp/grant-audit";
import { LastActiveOwnerError, runOwnerGuardedTransaction } from "./owner-guard";

export const getMembershipByOrganizationId = reactCache(
  async (organizationId: string, page?: number): Promise<TMember[]> => {
    validateInputs([organizationId, ZString], [page, ZOptionalNumber]);

    try {
      const membersData = await prisma.membership.findMany({
        where: { organizationId },
        select: {
          user: {
            select: {
              name: true,
              email: true,
              isActive: true,
              lastLoginAt: true,
            },
          },
          userId: true,
          accepted: true,
          role: true,
        },
        take: page ? ITEMS_PER_PAGE : undefined,
        skip: page ? ITEMS_PER_PAGE * (page - 1) : undefined,
      });

      const members = membersData.map((member) => {
        return {
          name: member.user?.name || "",
          email: member.user?.email || "",
          userId: member.userId,
          accepted: member.accepted,
          role: member.role,
          isActive: member.user?.isActive || false,
          lastLoginAt: member.user?.lastLoginAt ?? null,
        };
      });

      return members;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        logger.error({ err: loggableError(error) }, "Error fetching membership by organization id");
        throw new DatabaseError(error.message);
      }

      throw new UnknownError("Error while fetching members");
    }
  }
);

/**
 * Removes a member from the organization. `actorUserId` is the user who removes them (the member themselves
 * when leaving): the actor of the audit entries of any MCP grant the removal ends.
 */
export const deleteMembership = async (
  userId: string,
  organizationId: string,
  actorUserId: string
): Promise<
  {
    userId: string;
    role: "admin" | "contributor";
    teamId: string;
  }[]
> => {
  validateInputs([userId, ZString], [organizationId, ZString]);

  try {
    // The last-owner guard is read under the owners' lock, in the same transaction as the delete, so two
    // owners removed at once cannot both see "another owner is left" and leave the organization with none.
    // Each attempt returns the audit records of the grants it ended, so only the one that commits is audited.
    const { teamMemberships: deletedTeamMemberships, revokedMcpGrantAudits } =
      await runOwnerGuardedTransaction(
        organizationId,
        userId,
        async (tx) => {
          // The user's row, so that removals of the same user from different organizations run one after the
          // other: each decides whether only Dashboard viewer memberships remain (below) from what the other
          // committed, instead of both still counting the other's membership and neither revoking the grants.
          // Taken after the owners' lock, the order every guarded path takes them in, and before the user's
          // MCP grant and consent rows (`revokeAllUserOAuthGrants`), which a consent approval also takes after
          // the user's row.
          await lockUserActiveState(tx, userId);
          let grantAudits: TMcpGrantAuditRecord[] = [];

          const target = await tx.membership.findUnique({
            where: { userId_organizationId: { organizationId, userId } },
            select: { role: true, user: { select: { email: true } } },
          });

          // Someone left with only Dashboard viewer memberships keeps no OAuth grant from the wider role they
          // are losing: consents go and refresh tokens are revoked, as when a role edit makes them a viewer
          // (`updateMembership`), so the next consent offers only dashboards:read (ADR-0025). Decided and done
          // before the membership goes, so each ended grant's audit entries are filed under this organization
          // too: its grant reached it until now.
          if (target && target.role !== "dashboard_viewer") {
            const remaining = await tx.membership.findMany({
              where: { userId, organizationId: { not: organizationId } },
              select: { role: true },
            });
            if (hasOnlyDashboardViewerRoles(remaining)) {
              ({ grantAudits } = await revokeAllUserOAuthGrants(tx, userId));
            }
          }

          const teamMemberships = await tx.teamUser.findMany({
            where: {
              userId,
              team: {
                organizationId,
              },
            },
          });

          await tx.teamUser.deleteMany({
            where: {
              userId,
              team: {
                organizationId,
              },
            },
          });
          await tx.membership.delete({
            where: {
              userId_organizationId: {
                organizationId,
                userId,
              },
            },
          });

          // A pending invite is only as trustworthy as the member who sent it, so once the creator is out
          // of the organization it must stop granting access. Expired rather than deleted: admins still see
          // it in the invite list and can resend it on purpose. The same goes for an invite addressed to the
          // removed member, which would let them straight back in with its role (ENG-8359). The address is
          // matched ignoring case, as the invite's acceptance does.
          const now = new Date();
          const addressedToMember = target
            ? [{ email: { equals: escapeLikePattern(target.user.email), mode: "insensitive" as const } }]
            : [];
          await tx.invite.updateMany({
            where: {
              organizationId,
              OR: [{ creatorId: userId }, ...addressedToMember],
              expiresAt: { gt: now },
            },
            data: { expiresAt: now },
          });

          return { teamMemberships, revokedMcpGrantAudits: grantAudits };
        },
        // It may end the user's MCP grants, which can wait on a reconciling pass holding a grant row.
        { timeout: MCP_GRANT_REVOKE_TRANSACTION_TIMEOUT_MS }
      );

    // The membership first, as in a role change: it is what the removed user could still act on.
    await reconcileOrganizationMembership(organizationId, userId);
    await runPostCommitProjection("organization_membership_team_cleanup", () =>
      reconcileTeamWorkspaceRelationships({
        teamMemberships: deletedTeamMemberships.map(({ teamId }) => ({ teamId, userId })),
      })
    );
    await finishRevokedMcpGrants(revokedMcpGrantAudits, { actorUserId });

    return deletedTeamMemberships;
  } catch (error) {
    if (error instanceof LastActiveOwnerError) {
      throw new ValidationError("You cannot delete the last owner of the organization");
    }
    // A conflict that outlasted every retry may be the driver adapter's own error rather than P2034.
    if (error instanceof Prisma.PrismaClientKnownRequestError || isTransactionConflictError(error)) {
      throw new DatabaseError(error instanceof Error ? error.message : "Transaction conflict");
    }

    throw error;
  }
};

export const getMembershipsByUserId = reactCache(
  async (userId: string, page?: number): Promise<TMembership[]> => {
    validateInputs([userId, ZString], [page, ZOptionalNumber]);

    try {
      const memberships = await prisma.membership.findMany({
        where: {
          userId,
        },
        take: page ? ITEMS_PER_PAGE : undefined,
        skip: page ? ITEMS_PER_PAGE * (page - 1) : undefined,
      });

      return memberships;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

export const getMembersByOrganizationId = reactCache(
  async (organizationId: string): Promise<TOrganizationMember[]> => {
    validateInputs([organizationId, ZString]);

    try {
      const membersData = await prisma.membership.findMany({
        where: { organizationId },
        select: {
          user: {
            select: {
              name: true,
            },
          },
          role: true,
          userId: true,
        },
      });

      const members = membersData.map((member) => {
        return {
          id: member.userId,
          name: member.user?.name || "",
          role: member.role,
        };
      });

      return members;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

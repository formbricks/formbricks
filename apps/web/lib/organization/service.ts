import "server-only";
import { cache as reactCache } from "react";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { isPrismaKnownRequestError } from "@formbricks/database/errors";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { logger } from "@formbricks/logger";
import { ZId, ZOptionalNumber, ZString } from "@formbricks/types/common";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  TOrganization,
  TOrganizationBilling,
  TOrganizationCreateInput,
  TOrganizationUpdateInput,
  ZOrganizationCreateInput,
} from "@formbricks/types/organizations";
import { TUserNotificationSettings } from "@formbricks/types/user";
import { lookupAuthorizedOrganizationIds } from "@/lib/authorization/resource-list";
import { reconcileApiKeyRelationships } from "@/lib/authzed/api-key";
import { reconcileFeedbackDirectoryRelationships } from "@/lib/authzed/feedback-directory";
import { deleteOrganizationRelationships } from "@/lib/authzed/organization-membership";
import { runPostCommitProjection } from "@/lib/authzed/projection-boundary";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { cache } from "@/lib/cache";
import { invalidateWorkspaceStates } from "@/lib/cache/invalidate-workspace-states";
import { IS_FORMBRICKS_CLOUD, ITEMS_PER_PAGE } from "@/lib/constants";
import { updateUser } from "@/lib/user/service";
import { getBillingUsageCycleWindow } from "@/lib/utils/billing";
import { loggableError } from "@/lib/utils/loggable-error";
import { getWorkspaces } from "@/lib/workspace/service";
import { enqueueOrganizationDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { CLOUD_FREE_PLAN_LIMITS } from "@/modules/ee/billing/lib/cloud-plan";
import { cleanupStripeCustomer } from "@/modules/ee/billing/lib/organization-billing";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { countOrganizationResponses } from "@/modules/organization/usage/lib/response-count";
import { deleteWorkspaceFilesBestEffort } from "@/modules/storage/service";
import { validateInputs } from "../utils/validate";

export const select = {
  id: true,
  createdAt: true,
  updatedAt: true,
  name: true,
  billing: {
    select: {
      stripeCustomerId: true,
      limits: true,
      usageCycleAnchor: true,
      stripe: true,
    },
  },
  isAISmartToolsEnabled: true,
  whitelabel: true,
  displayTimeZone: true,
} satisfies Prisma.OrganizationSelect;

type TOrganizationWithBilling = Prisma.OrganizationGetPayload<{ select: typeof select }>;

const getDefaultOrganizationBilling = (): TOrganizationBilling => ({
  limits: {
    workspaces: IS_FORMBRICKS_CLOUD ? CLOUD_FREE_PLAN_LIMITS.workspaces : 3,
    monthly: {
      responses: IS_FORMBRICKS_CLOUD ? CLOUD_FREE_PLAN_LIMITS.monthlyResponses : 1500,
      workflowRuns: null,
    },
  },
  stripeCustomerId: null,
  usageCycleAnchor: null,
});

const mapOrganizationBilling = (billing: TOrganizationWithBilling["billing"]): TOrganizationBilling => {
  const defaultBilling = getDefaultOrganizationBilling();

  if (!billing) {
    return defaultBilling;
  }

  return {
    stripeCustomerId: billing.stripeCustomerId,
    limits: billing.limits,
    usageCycleAnchor: billing.usageCycleAnchor,
    ...(billing.stripe == null ? {} : { stripe: billing.stripe }),
  };
};

const mapOrganization = (organization: TOrganizationWithBilling): TOrganization => ({
  id: organization.id,
  createdAt: organization.createdAt,
  updatedAt: organization.updatedAt,
  name: organization.name,
  billing: mapOrganizationBilling(organization.billing),
  isAISmartToolsEnabled: organization.isAISmartToolsEnabled,
  whitelabel: organization.whitelabel as TOrganization["whitelabel"],
  displayTimeZone: organization.displayTimeZone,
});

export const getOrganizationsTag = (organizationId: string) => `organizations-${organizationId}`;
export const getOrganizationsByUserIdCacheTag = (userId: string) => `users-${userId}-organizations`;

export const getOrganizationsByUserId = reactCache(
  async (userId: string, page?: number): Promise<TOrganization[]> => {
    validateInputs([userId, ZString], [page, ZOptionalNumber]);

    try {
      const organizationIds = await lookupAuthorizedOrganizationIds({ type: "user", id: userId });
      if (organizationIds.length === 0) return [];

      const organizations = await prisma.organization.findMany({
        where: {
          id: { in: [...organizationIds] },
        },
        select,
        take: page ? ITEMS_PER_PAGE : undefined,
        skip: page ? ITEMS_PER_PAGE * (page - 1) : undefined,
      });
      if (!organizations) {
        throw new ResourceNotFoundError("Organizations by UserId", userId);
      }
      return organizations.map(mapOrganization);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

export const getOrganizationByWorkspaceId = reactCache(
  async (workspaceId: string): Promise<TOrganization | null> => {
    validateInputs([workspaceId, ZId]);

    try {
      const organization = await prisma.organization.findFirst({
        where: {
          workspaces: {
            some: {
              id: workspaceId,
            },
          },
        },
        select: { ...select, memberships: true },
      });

      return organization ? mapOrganization(organization) : null;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        logger.error(error, "Error getting organization by workspace id");
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

export const getOrganization = reactCache(async (organizationId: string): Promise<TOrganization | null> => {
  validateInputs([organizationId, ZString]);

  try {
    const organization = await prisma.organization.findUnique({
      where: {
        id: organizationId,
      },
      select,
    });
    return organization ? mapOrganization(organization) : null;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
});

const insertOrganization = async (
  client: Prisma.TransactionClient | typeof prisma,
  organizationInput: TOrganizationCreateInput
): Promise<TOrganization> => {
  const organization = await client.organization.create({
    data: {
      ...organizationInput,
      billing: {
        create: getDefaultOrganizationBilling(),
      },
    },
    select,
  });

  return mapOrganization(organization);
};

/** The security trail for a created organization; written once the row is committed. */
const logOrganizationCreated = (organization: TOrganization): void => {
  logger.warn(
    { securityEvent: "organization.created", organizationId: organization.id },
    "Organization created"
  );
};

export const createOrganization = async (
  organizationInput: TOrganizationCreateInput
): Promise<TOrganization> => {
  try {
    validateInputs([organizationInput, ZOrganizationCreateInput]);
    const organization = await insertOrganization(prisma, organizationInput);
    logOrganizationCreated(organization);
    return organization;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

/** One lock for every claim of an instance's only organization; see {@link createOrganizationIfNoneExists}. */
const FIRST_ORGANIZATION_LOCK = "instance:first-organization";

/**
 * Create the instance's first organization, or nothing if one already exists: `null` then. The check and the
 * insert run in one transaction under an advisory lock, so two concurrent claims on a single-organization
 * instance cannot both pass an "are there no organizations yet?" check and leave it with two (ENG-7313).
 */
export const createOrganizationIfNoneExists = async (
  organizationInput: TOrganizationCreateInput
): Promise<TOrganization | null> => {
  try {
    validateInputs([organizationInput, ZOrganizationCreateInput]);
    const organization = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${FIRST_ORGANIZATION_LOCK}))`;
      if (await tx.organization.findFirst({ select: { id: true } })) return null;
      return insertOrganization(tx, organizationInput);
    });
    if (organization) logOrganizationCreated(organization);
    return organization;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

export const updateOrganization = async (
  organizationId: string,
  data: Partial<TOrganizationUpdateInput>
): Promise<TOrganization> => {
  try {
    const { billing, ...organizationData } = data;

    const updatedOrganization = await prisma.$transaction(async (tx) => {
      const existingOrganization = await tx.organization.findUnique({
        where: {
          id: organizationId,
        },
        select: {
          id: true,
        },
      });

      if (!existingOrganization) {
        throw new ResourceNotFoundError("Organization", organizationId);
      }

      if (Object.keys(organizationData).length > 0) {
        await tx.organization.update({
          where: {
            id: organizationId,
          },
          data: organizationData,
        });
      }

      if (billing) {
        const fallbackBilling = getDefaultOrganizationBilling();

        await tx.organizationBilling.upsert({
          where: {
            organizationId,
          },
          create: {
            organizationId,
            stripeCustomerId: billing.stripeCustomerId,
            limits: billing.limits,
            usageCycleAnchor: billing.usageCycleAnchor,
            ...(billing.stripe === undefined ? {} : { stripe: billing.stripe }),
          },
          update: {
            stripeCustomerId: billing.stripeCustomerId,
            limits: billing.limits ?? fallbackBilling.limits,
            usageCycleAnchor: billing.usageCycleAnchor ?? fallbackBilling.usageCycleAnchor,
            ...(billing.stripe === undefined ? {} : { stripe: billing.stripe }),
          },
        });
      }

      return tx.organization.findUnique({
        where: {
          id: organizationId,
        },
        select: { ...select, memberships: true, workspaces: { select: { id: true } } }, // include memberships & workspaces
      });
    });

    if (!updatedOrganization) {
      throw new ResourceNotFoundError("Organization", organizationId);
    }

    const organization = {
      ...mapOrganization(updatedOrganization),
      memberships: undefined,
      workspaces: undefined,
    };

    return organization;
  } catch (error) {
    if (isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound)) {
      throw new ResourceNotFoundError("Organization", organizationId);
    }
    throw error; // Re-throw any other errors
  }
};

/** Its Hub tenants are purged through the deletion cleanup queue, queued in the transaction (ENG-7614). */
export const deleteOrganization = async (organizationId: string) => {
  validateInputs([organizationId, ZId]);
  try {
    const { deletedOrganization, drainNowIds } = await prisma.$transaction(
      async (tx) => {
        // The organization first, as knowledge-graph reassignment does before it locks workspaces; then
        // workspaces and surveys, which a survey reset's FOR KEY SHARE waits on, before the audit rows.
        await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE`;
        await tx.$queryRaw`
          SELECT "id" FROM "Workspace" WHERE "organizationId" = ${organizationId} ORDER BY "id" FOR UPDATE
        `;
        await tx.$queryRaw`
          SELECT s."id"
          FROM "Survey" s
          JOIN "Workspace" w ON w."id" = s."workspaceId"
          WHERE w."organizationId" = ${organizationId}
          ORDER BY s."id"
          FOR UPDATE OF s
        `;
        await requestEmailAuditErasureRequired({ organizationId }, tx);
        const deleted = await tx.organization.delete({
          where: {
            id: organizationId,
          },
          select: {
            id: true,
            name: true,
            billing: {
              select: {
                stripeCustomerId: true,
              },
            },
            memberships: {
              select: {
                userId: true,
              },
            },
            // legacyEnvironmentId is read off the *deleted* rows so both storage prefixes are captured
            // before the cascade takes the workspace rows; getWorkspaceLegacyStoragePrefixes can't be used.
            workspaces: {
              select: {
                id: true,
                legacyEnvironmentId: true,
              },
            },
            teams: {
              select: {
                id: true,
              },
            },
            apiKeys: {
              select: {
                id: true,
              },
            },
            feedbackDirectories: {
              select: {
                id: true,
                workspaces: { select: { workspaceId: true } },
              },
            },
          },
        });
        const tenantIds = deleted.feedbackDirectories.map(({ id }) => id);
        const { drainNowIds: enqueuedDrainNowIds } = await enqueueOrganizationDeletionCleanups(tx, {
          organizationId,
          tenantIds,
        });
        return { deletedOrganization: deleted, drainNowIds: enqueuedDrainNowIds };
      },
      { timeout: 60_000 }
    );

    await runPostCommitProjection("organization_delete_relationship_cleanup", () =>
      deleteOrganizationRelationships(organizationId)
    );
    await runPostCommitProjection("organization_delete_team_workspace_cleanup", () =>
      reconcileTeamWorkspaceRelationships({
        teamIds: deletedOrganization.teams.map(({ id }) => id),
        workspaceIds: deletedOrganization.workspaces.map(({ id }) => id),
      })
    );
    await runPostCommitProjection("organization_delete_api_key_cleanup", () =>
      reconcileApiKeyRelationships({
        apiKeyIds: deletedOrganization.apiKeys.map(({ id }) => id),
      })
    );
    await runPostCommitProjection("organization_delete_feedback_directory_cleanup", () =>
      reconcileFeedbackDirectoryRelationships({
        assignments: deletedOrganization.feedbackDirectories.flatMap((directory) =>
          directory.workspaces.map(({ workspaceId }) => ({
            feedbackDirectoryId: directory.id,
            workspaceId,
          }))
        ),
        feedbackDirectoryIds: deletedOrganization.feedbackDirectories.map(({ id }) => id),
      })
    );

    // ENG-3703: the client routes serve these states without looking the workspace up.
    await invalidateWorkspaceStates(
      deletedOrganization.workspaces.map(({ id }) => id),
      "organization deletion",
      { organizationId }
    );

    const stripeCustomerId = deletedOrganization.billing?.stripeCustomerId;
    if (IS_FORMBRICKS_CLOUD && stripeCustomerId) {
      await cleanupStripeCustomer(stripeCustomerId);
    }

    // Never thrown, and bounded: what isn't done stays queued for the drain job. Lazy: the drain imports this
    // module via the response service.
    const logDeferredPurge = (error: unknown) =>
      logger.error(
        { err: loggableError(error), organizationId },
        "Deferred a deleted organization's Hub purge"
      );
    try {
      const { drainAfterCommit } = await import("@/modules/deletion-cleanup/lib/drain-after-commit");
      await drainAfterCommit(drainNowIds, logDeferredPurge);
    } catch (error) {
      logDeferredPurge(error);
    }

    // Best-effort: remove each workspace's uploaded files (survey media, logos, response
    // attachments). The cascade has already dropped every row that referenced them, so leaving
    // them behind orphans respondent data in the bucket with nothing left to enumerate it by.
    for (const workspace of deletedOrganization.workspaces) {
      await deleteWorkspaceFilesBestEffort(workspace);
    }
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

// The count scans every response the organization collected this cycle and feeds only usage banners and
// prompts, so a minute of staleness is fine (ENG-3789).
const MONTHLY_RESPONSE_COUNT_CACHE_TTL_MS = 60 * 1000;

export const getMonthlyOrganizationResponseCount = reactCache(
  async (organizationId: string): Promise<number> => {
    validateInputs([organizationId, ZId]);

    try {
      const organization = await getOrganization(organizationId);
      if (!organization) {
        throw new ResourceNotFoundError("Organization", organizationId);
      }

      const usageCycleWindow = getBillingUsageCycleWindow(organization.billing);

      return await cache.withCache(
        () =>
          countOrganizationResponses(organizationId, {
            gte: usageCycleWindow.start,
            lt: usageCycleWindow.end,
          }),
        createCacheKey.organization.monthlyResponseCount(
          organizationId,
          String(usageCycleWindow.start.getTime())
        ),
        MONTHLY_RESPONSE_COUNT_CACHE_TTL_MS
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

export const getMonthlyOrganizationWorkflowRunCount = reactCache(
  async (organizationId: string): Promise<number> => {
    validateInputs([organizationId, ZId]);

    try {
      const organization = await getOrganization(organizationId);
      if (!organization) {
        throw new ResourceNotFoundError("Organization", organizationId);
      }

      const usageCycleWindow = getBillingUsageCycleWindow(organization.billing);

      const workspaces = await getWorkspaces(organizationId);
      const workspaceIds = workspaces.map((workspace) => workspace.id);

      // Mirror the metered usage: count only non-dry runs in the current billing cycle, scoped to the
      // organization's workspaces. Dry runs are excluded from billing, so they must not show as usage.
      const workflowRunAggregations = await prisma.workflowRun.aggregate({
        _count: {
          id: true,
        },
        where: {
          AND: [
            { workspaceId: { in: workspaceIds } },
            { isDryRun: false },
            // A skipped Schedule firing started no run and is never billed (ADR 0084).
            { status: { not: "skipped" } },
            { createdAt: { gte: usageCycleWindow.start, lt: usageCycleWindow.end } },
          ],
        },
      });

      return workflowRunAggregations._count.id;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

export const subscribeOrganizationMembersToSurveyResponses = async (
  surveyId: string,
  createdBy: string,
  organizationId: string
): Promise<void> => {
  const surveyCreator = await prisma.user.findUnique({
    where: {
      id: createdBy,
    },
  });

  if (!surveyCreator) {
    throw new ResourceNotFoundError("User", createdBy);
  }

  // A Prisma JSON column, so `any` until the PrismaJson declarations reach apps/web (ENG-7897).
  const creatorNotificationSettings: TUserNotificationSettings | null = surveyCreator.notificationSettings;
  if (creatorNotificationSettings?.unsubscribedOrganizationIds?.includes(organizationId)) {
    return;
  }

  const defaultSettings = { alert: {} as NonNullable<TUserNotificationSettings["alert"]> };
  const updatedNotificationSettings: TUserNotificationSettings = {
    ...defaultSettings,
    ...creatorNotificationSettings,
    alert: creatorNotificationSettings?.alert
      ? { ...creatorNotificationSettings.alert }
      : defaultSettings.alert,
  };

  updatedNotificationSettings.alert[surveyId] = true;

  await updateUser(surveyCreator.id, {
    notificationSettings: updatedNotificationSettings,
  });
};

export const getOrganizationsWhereUserIsSingleOwner = reactCache(
  async (userId: string): Promise<TOrganization[]> => {
    validateInputs([userId, ZString]);
    try {
      const orgs = await prisma.organization.findMany({
        where: {
          memberships: {
            some: {
              userId,
              role: "owner",
            },
          },
        },
        select: {
          ...select,
          memberships: {
            where: {
              role: "owner",
            },
          },
        },
      });

      // Filter to only include orgs where there is exactly one owner
      const filteredOrgs = orgs
        .filter((org) => org.memberships.length === 1)
        .map((org) => ({
          ...mapOrganization(org),
          memberships: undefined, // Remove memberships from the return object to match TOrganization type
        }));

      return filteredOrgs;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

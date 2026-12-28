import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import type { TOrganizationRole } from "@formbricks/types/memberships";
import type { TOrganization } from "@formbricks/types/organizations";
import { DEFAULT_ORGANIZATION_ID, DEFAULT_ORGANIZATION_ROLE, IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getIsEligibleFirstOrganizationOwner } from "@/lib/instance/service";
import { createOrganization, createOrganizationIfNoneExists } from "@/lib/organization/service";
import { loggableError } from "@/lib/utils/loggable-error";
import { DEFAULT_WORKSPACE_NAME } from "@/lib/workspace/constants";
import { ensureCloudStripeSetupForOrganization } from "@/modules/ee/billing/lib/organization-billing";
import { resolveSetupOrganizationCreation } from "@/modules/setup/organization/lib/setup-organization-policy";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";

/** Role a new SSO member gets in an organization that already existed. Legacy default (PR #5046). */
const FALLBACK_EXISTING_ORGANIZATION_ROLE: TOrganizationRole = "manager";

export type TDefaultOrganizationAssignment = Readonly<{
  organizationId: string;
  role: TOrganizationRole;
}>;

/**
 * Find-or-create the organization named by `DEFAULT_ORGANIZATION_ID` and resolve the role its new SSO
 * member should get, restoring the pre-v5 behavior that the NextAuth→Better Auth migration dropped
 * (ENG-2089; the env var was last honored by `sso-handlers.ts` before PR #5046 replaced it with
 * `AUTH_SSO_DEFAULT_TEAM_ID`).
 *
 * Role: the sign-up that *creates* the organization gets `owner`, so the first user through can
 * administer it; every later sign-up gets `DEFAULT_ORGANIZATION_ROLE`, defaulting to `manager`.
 *
 * Creating a missing organization follows the setup flow's first-organization rule
 * (`resolveSetupOrganizationCreation`, ENG-7313, ENG-7530): only the user
 * `getIsEligibleFirstOrganizationOwner` names (the bootstrap administrator, else the earliest user) may
 * create it, and on a single-organization instance only through `createOrganizationIfNoneExists`, under the
 * lock the setup flow takes, while no organization exists.
 * Any other sign-up is provisioned without an organization rather than becoming the owner of one it
 * re-created, or of a second organization next to the instance's own.
 *
 * Returns `null` when there is nothing to assign to: no env var, creation not allowed, or creation failed.
 * Callers treat
 * that as "provision the user without an organization" rather than as a sign-in failure: this runs
 * post-commit, after Better Auth has already created the user (see `provisionSsoUserMemberships`).
 *
 * Unlike the legacy handler, an organization created here also gets a workspace (and, on Cloud,
 * Stripe setup) — v5 requires one, so creating the bare organization would drop the user into an
 * unusable instance.
 */
export const ensureDefaultOrganization = async ({
  userId,
  userName,
}: {
  userId: string;
  userName: string;
}): Promise<TDefaultOrganizationAssignment | null> => {
  const defaultOrganizationId = DEFAULT_ORGANIZATION_ID;
  if (!defaultOrganizationId) return null;

  // Read through prisma rather than the reactCache'd `getOrganization`: this is called from a retried
  // post-commit path, where a cached miss from the previous attempt would send us into a second create
  // and a guaranteed unique-constraint failure.
  const findExisting = async (): Promise<TDefaultOrganizationAssignment | null> => {
    const existing = await prisma.organization.findUnique({
      where: { id: defaultOrganizationId },
      select: { id: true },
    });
    if (!existing) return null;
    return {
      organizationId: existing.id,
      role: DEFAULT_ORGANIZATION_ROLE ?? FALLBACK_EXISTING_ORGANIZATION_ROLE,
    };
  };

  // Set once `createOrganization` has committed. After that point the organization exists, so a later
  // failure must not be read back as "a concurrent sign-up created it" and answered with the
  // configured role — see the catch below.
  let createdOrganizationId: string | null = null;

  try {
    const existing = await findExisting();
    if (existing) return existing;

    // The setup flow's first-organization rule (ENG-7313) decides whether this user may create it, with one
    // addition: on a multi-org instance, where that rule lets anyone create their own organization, this one
    // is still the organization every SSO sign-up joins, so only the first-organization owner creates it.
    const creation = await resolveSetupOrganizationCreation(userId);
    const mayCreate =
      creation.allowed && (creation.claimsInstance || (await getIsEligibleFirstOrganizationOwner(userId)));
    const organizationInput = { id: defaultOrganizationId, name: `${userName}'s Organization` };
    // On a single-org instance it is the instance's only organization, claimed under the setup flow's lock.
    let organization: TOrganization | null = null;
    if (mayCreate) {
      organization = creation.claimsInstance
        ? await createOrganizationIfNoneExists(organizationInput)
        : await createOrganization(organizationInput);
    }

    if (!organization) {
      // A concurrent sign-up may have created it meanwhile: join it then, never a second organization.
      const raced = await findExisting();
      if (raced) return raced;
      logger.warn(
        `Default organization "${defaultOrganizationId}" does not exist, and only the instance's first-organization owner may create it, on a single-organization instance only while no organization exists; the new SSO user was created without an organization`
      );
      return null;
    }
    createdOrganizationId = organization.id;

    if (IS_FORMBRICKS_CLOUD) {
      ensureCloudStripeSetupForOrganization(organization.id).catch((error) => {
        logger.error(
          { ...loggableError(error), organizationId: organization.id },
          "Stripe setup failed after default organization creation"
        );
      });
    }

    // The organization was created just above and owns no workspaces, so there is no cap to enforce.
    await createWorkspace(organization.id, { name: DEFAULT_WORKSPACE_NAME }, { workspaceLimit: null });

    return { organizationId: organization.id, role: "owner" };
  } catch (error) {
    // Never throw from here: this runs post-commit, after Better Auth has created the user, so a
    // throw would surface as a mid-sign-in error without undoing anything.
    if (createdOrganizationId) {
      // The organization committed and its setup then failed, most likely the workspace. There is no
      // transaction spanning the two — `createOrganization` and `createWorkspace` each commit their
      // own — so nothing rolls back, and the org may be sitting there without a workspace.
      //
      // Still answer `owner` rather than falling through to the re-read below. This user is the
      // organization's only member; an owner can create the missing workspace from the UI, whereas
      // the configured role (`manager` by default) can leave it with nobody able to administer it.
      logger.error(
        loggableError(error),
        `Default organization "${defaultOrganizationId}" was created but its setup did not finish; it may have no workspace`
      );
      return { organizationId: createdOrganizationId, role: "owner" };
    }

    // Otherwise the create itself failed — most realistically a concurrent first sign-up won the
    // race. Re-read once so that case still assigns, and give up on the assignment if not.
    const raced = await findExisting().catch(() => null);
    if (raced) return raced;

    logger.error(
      loggableError(error),
      `Failed to resolve DEFAULT_ORGANIZATION_ID "${defaultOrganizationId}" for a new SSO user; the user was created without an organization`
    );
    return null;
  }
};

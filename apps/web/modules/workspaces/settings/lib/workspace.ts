import "server-only";
import { prisma } from "@formbricks/database";
import {
  getUniqueConstraintFields,
  isPrismaKnownRequestError,
  isUniqueConstraintError,
} from "@formbricks/database/errors";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  ValidationError,
} from "@formbricks/types/errors";
import { TWorkspace, TWorkspaceUpdateInput, ZWorkspaceUpdateInput } from "@formbricks/types/workspace";
import { reconcileBrandKitRelationships } from "@/lib/authzed/brand-kit";
import { reconcileFeedbackDirectoryRelationships } from "@/lib/authzed/feedback-directory";
import { runPostCommitProjection } from "@/lib/authzed/projection-boundary";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { invalidateWorkspaceStates } from "@/lib/cache/invalidate-workspace-states";
import { DEFAULT_LOCALE } from "@/lib/constants";
import { validateInputs } from "@/lib/utils/validate";
import { BrandKitLimitReachedError } from "@/modules/brand-kits/lib/kit-errors";
import { withDefaultKitLook, workspaceDefaultKitSelect } from "@/modules/brand-kits/lib/kit-look";
import {
  deleteBrandKitFilesBestEffort,
  retainKitReferencedFiles,
} from "@/modules/brand-kits/lib/kit-storage";
import { NEW_KIT_STYLING } from "@/modules/brand-kits/lib/kits";
import { BRAND_KIT_ORGANIZATION_LIMIT, type TBrandKitSummary } from "@/modules/brand-kits/types";
import { enqueueWorkspaceDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import {
  organizationBrandingSelect,
  withOrganizationBranding,
} from "@/modules/ee/whitelabel/remove-branding/lib/organization-branding";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { deleteWorkspaceFilesBestEffort } from "@/modules/storage/service";

const DEFAULT_WORKSPACE_LANGUAGE: Prisma.LanguageCreateWithoutWorkspaceInput = {
  code: DEFAULT_LOCALE,
  alias: null,
};

const selectWorkspace = {
  id: true,
  createdAt: true,
  updatedAt: true,
  name: true,
  organizationId: true,
  languages: true,
  recontactDays: true,
  config: true,
  placement: true,
  clickOutsideClose: true,
  overlay: true,
  overlayColor: true,
  overlayOpacity: true,
  appSetupCompleted: true,
  customHeadScripts: true,
  ...workspaceDefaultKitSelect,
  ...organizationBrandingSelect,
};

/** A selected row as `TWorkspace`: the default kit's look and the organization's branding in place. */
const toWorkspace = <
  T extends Parameters<typeof withDefaultKitLook>[0] & Parameters<typeof withOrganizationBranding>[0],
>(
  row: T
) => withOrganizationBranding(withDefaultKitLook(row));

const WORKSPACE_NAME_TAKEN = "A workspace with this name already exists in your organization";

/**
 * The organization's `(organizationId, name)` key refused a write: a create or rename to a name the
 * organization already uses. That is the caller's input, not a database fault (ENG-7509).
 */
const isWorkspaceNameTaken = (error: unknown): boolean =>
  isUniqueConstraintError(error) && getUniqueConstraintFields(error).includes("name");

export const updateWorkspace = async (
  workspaceId: string,
  inputWorkspace: TWorkspaceUpdateInput
): Promise<TWorkspace> => {
  validateInputs([workspaceId, ZId], [inputWorkspace, ZWorkspaceUpdateInput]);
  // ENG-1919: organizationId is the workspace's tenant anchor, set at creation and immutable on
  // update. Persisting a caller-supplied organizationId here would let an authorized workspace
  // owner move their workspace (and all its data) into another organization, so it is stripped.
  // expectedUpdatedAt is a concurrency baseline, not a column — writing it would be nonsense and
  // would also fight Prisma's own @updatedAt.
  //
  // ENG-2949: custom CSS is written only by `updateWorkspaceCustomCss`, which checks the stricter role,
  // the plan and the processor. `ZWorkspaceUpdateInput` has no such keys, but validation above does not
  // replace the input, so a caller passing them would otherwise reach the write untouched.
  //
  // ADR-0067: the theme and logo belong to the Workspace default kit, which other workspaces may share, so
  // a workspace manager can't change them here: the kit editor writes them, behind `brandKit.manage`.
  // `expectedUpdatedAt` guarded the logo write and goes with it.
  const {
    organizationId: _organizationId,
    expectedUpdatedAt: _expectedUpdatedAt,
    customCss: _customCss,
    customCssPrevious: _customCssPrevious,
    styling: _styling,
    logo: _logo,
    ...data
  } = inputWorkspace as TWorkspaceUpdateInput & { customCss?: unknown; customCssPrevious?: unknown };

  let updatedWorkspace: TWorkspace;
  try {
    updatedWorkspace = toWorkspace(
      await prisma.workspace.update({ where: { id: workspaceId }, data, select: selectWorkspace })
    );
  } catch (error) {
    if (isWorkspaceNameTaken(error)) {
      throw new InvalidInputError(WORKSPACE_NAME_TAKEN);
    }
    if (isPrismaKnownRequestError(error)) {
      throw new DatabaseError(error.message);
    }
    throw error;
  }

  await runPostCommitProjection("workspace_update", () =>
    reconcileTeamWorkspaceRelationships({ workspaceIds: [workspaceId] })
  );

  return updatedWorkspace;
};

/**
 * Locks the organization for a workspace create and reads its Organization default kit, so the workspace
 * cap (ENG-3921) and the kit limit are enforced inside the creating transaction, and whether the new
 * workspace gets a fresh kit is decided under the lock the `brand_kit_workspace_default` trigger takes.
 *
 * A count read outside the transaction is a check-then-act race: a burst of concurrent creates all
 * read the same count before any of them commits, so every one passes and the organization lands as
 * far past its cap as the burst is wide. Locking the organization row first makes concurrent creates
 * for one organization take turns, and under READ COMMITTED the count that follows sees every
 * workspace an earlier lock holder committed.
 *
 * The parent row is locked rather than the workspaces because it always exists: `FOR UPDATE` over an
 * organization's workspaces locks nothing while it has none. FOR NO KEY UPDATE (not FOR UPDATE)
 * because concurrent creates only need to serialize with each other; it does not conflict with the
 * FOR KEY SHARE lock every insert of an organization-owned row takes on this row through its foreign
 * key, so teams, memberships and invites are not held up behind a workspace create. It must be the
 * transaction's first lock: the caller holds nothing yet while it waits, so it cannot close a
 * deadlock cycle.
 */
const lockOrganizationForWorkspaceCreate = async (
  tx: Prisma.TransactionClient,
  organizationId: string
): Promise<{ defaultBrandKitId: string | null }> => {
  const [organization] = await tx.$queryRaw<Array<{ id: string; defaultBrandKitId: string | null }>>`
    SELECT "id", "defaultBrandKitId"
    FROM "Organization"
    WHERE "id" = ${organizationId}
    FOR NO KEY UPDATE
  `;

  if (!organization) {
    throw new ResourceNotFoundError("Organization", organizationId);
  }
  return organization;
};

const assertWorkspaceLimitNotReached = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  workspaceLimit: number
): Promise<void> => {
  const workspaceCount = await tx.workspace.count({ where: { organizationId } });

  if (workspaceCount >= workspaceLimit) {
    throw new OperationNotAllowedError("Organization workspace limit reached");
  }
};

/**
 * Without an Organization default kit the `brand_kit_workspace_default` trigger creates a fresh kit, which
 * counts toward `BRAND_KIT_ORGANIZATION_LIMIT` like any other (`createBrandKit`): at the limit the
 * workspace is refused. Runs under the organization lock, which the trigger takes too.
 */
const assertFreshBrandKitAllowed = async (
  tx: Prisma.TransactionClient,
  organizationId: string
): Promise<void> => {
  const kitCount = await tx.brandKit.count({ where: { organizationId } });
  if (kitCount >= BRAND_KIT_ORGANIZATION_LIMIT) {
    throw new BrandKitLimitReachedError(
      kitCount,
      BRAND_KIT_ORGANIZATION_LIMIT,
      `An organization can have at most ${BRAND_KIT_ORGANIZATION_LIMIT} brand kits, so a new workspace can't get its own kit. Set an Organization default kit or delete a kit first.`
    );
  }
};

export type TCreateWorkspaceOptions = {
  /**
   * The most workspaces the organization may own once this one exists, as resolved by
   * `getOrganizationWorkspacesLimit`. Resolve it before calling: it can read through to Stripe, and
   * that must not happen while the organization row is locked. `Infinity` means unlimited.
   *
   * `null` only for the first workspace of an organization the caller has just created, which owns
   * none yet. It is required rather than optional so a new path that adds a workspace to an existing
   * organization cannot skip the cap by omission.
   */
  workspaceLimit: number | null;
};

/**
 * A created workspace, and the fresh kit the database gave it (ENG-7666): `null` when it started with the
 * Organization default kit. Decided in the creating transaction, under the organization lock, so an
 * Organization default kit set right after the create doesn't make an inherited kit look fresh.
 */
export type TCreatedWorkspace = TWorkspace & { freshBrandKit: { id: string; name: string } | null };

export const createWorkspace = async (
  organizationId: string,
  workspaceInput: TWorkspaceUpdateInput,
  { workspaceLimit }: TCreateWorkspaceOptions
): Promise<TCreatedWorkspace> => {
  validateInputs([organizationId, ZId], [workspaceInput, ZWorkspaceUpdateInput]);

  if (!workspaceInput.name) {
    throw new ValidationError("Workspace Name is required");
  }

  // expectedUpdatedAt shares ZWorkspaceUpdateInput with the update path but is a concurrency
  // baseline, not a column; leaving it in would hand Prisma an unknown field on create.
  // ENG-2949: a new workspace starts without custom CSS; see `updateWorkspace` for why it is stripped.
  // ADR-0067: a new workspace's look is its Workspace default kit, which the database picks (the
  // `brand_kit_workspace_default` trigger): the Organization default kit, or a fresh kit with Formbricks'
  // default styling. A theme or logo in the input would edit a kit other workspaces may share, so neither
  // is taken here.
  const {
    teamIds,
    config: configInput,
    expectedUpdatedAt: _expectedUpdatedAt,
    customCss: _customCss,
    customCssPrevious: _customCssPrevious,
    styling: _styling,
    logo: _logo,
    ...data
  } = workspaceInput as TWorkspaceUpdateInput & { customCss?: unknown; customCssPrevious?: unknown };
  // Captured out here so the guard above still narrows it: inside the transaction callback below,
  // TypeScript widens workspaceInput.name back to `string | undefined`.
  const name = workspaceInput.name;
  let workspace: TCreatedWorkspace;

  try {
    // The cap check, the ownership check and the writes share one transaction: it keeps each check
    // atomic with the write it guards (the cap cannot be raced past, a team cannot leave the
    // organization in between), and stops a failed createMany from leaving an orphan workspace with no
    // team links.
    workspace = (await prisma.$transaction(async (tx) => {
      const { defaultBrandKitId: organizationDefaultKitId } = await lockOrganizationForWorkspaceCreate(
        tx,
        organizationId
      );
      if (workspaceLimit !== null && Number.isFinite(workspaceLimit)) {
        await assertWorkspaceLimitNotReached(tx, organizationId, workspaceLimit);
      }
      if (organizationDefaultKitId === null) await assertFreshBrandKitAllowed(tx, organizationId);

      // ENG-1922: teamIds are caller-supplied. Validate that every team belongs to this
      // organization before linking it — otherwise a caller could attach another org's team
      // to their workspace (a cross-tenant WorkspaceTeam write). The FK only enforces that the
      // team exists, not that it belongs here, so this must be checked at the app layer. A
      // foreign-but-real id and a nonexistent id fail identically, so this is not an
      // existence oracle for other orgs' teams.
      if (teamIds && teamIds.length > 0) {
        const uniqueTeamIds = new Set(teamIds);
        if (uniqueTeamIds.size !== teamIds.length) {
          throw new ValidationError("teamIds must be unique");
        }
        const teams = await tx.team.findMany({
          where: { id: { in: teamIds }, organizationId },
          select: { id: true },
        });
        if (teams.length !== uniqueTeamIds.size) {
          const foundTeamIds = new Set(teams.map((team) => team.id));
          const foreignTeamIds = [...uniqueTeamIds].filter((teamId) => !foundTeamIds.has(teamId));
          // ENG-1922: log the rejected cross-organization attempt for security observability.
          // Only tenant identifiers (org id + the caller-supplied team ids) are logged — no PII.
          logger.warn(
            { organizationId, foreignTeamIds },
            "Rejected cross-organization team assignment on workspace creation (ENG-1922)"
          );
          throw new ValidationError("teamIds must belong to the organization");
        }
      }

      const createdWorkspace = await tx.workspace.create({
        data: {
          ...data,
          // Built explicitly rather than spread from the caller: the default survey language has to be
          // one of the workspace's own languages, and a workspace being created has only the seeded
          // `DEFAULT_WORKSPACE_LANGUAGE`. It is configured afterwards from workspace settings, where
          // the workspace PATCH route can validate it against the languages that exist (ENG-2816).
          config: {
            channel: configInput?.channel ?? null,
            industry: configInput?.industry ?? null,
          },
          name,
          organizationId,
          languages: {
            create: [DEFAULT_WORKSPACE_LANGUAGE],
          },
        },
        select: selectWorkspace,
      });

      if (teamIds) {
        await tx.workspaceTeam.createMany({
          data: teamIds.map((teamId) => ({
            workspaceId: createdWorkspace.id,
            teamId,
          })),
        });
      }

      if (organizationDefaultKitId !== null) {
        return { ...toWorkspace(createdWorkspace), freshBrandKit: null };
      }

      // Only the kit just created by the trigger gets the same defaults as New brand kit.
      // The workspace insert read its styling before this update.
      const { styling, ...freshBrandKit } = (await tx.brandKit.update({
        where: { id: createdWorkspace.defaultBrandKitId, organizationId },
        data: { styling: NEW_KIT_STYLING },
        select: { id: true, name: true, styling: true },
      })) as Pick<TBrandKitSummary, "id" | "name" | "styling">;
      return { ...toWorkspace(createdWorkspace), styling, freshBrandKit };
    })) as TCreatedWorkspace;
  } catch (error) {
    if (isWorkspaceNameTaken(error)) {
      throw new InvalidInputError(WORKSPACE_NAME_TAKEN);
    }
    if (isPrismaKnownRequestError(error)) {
      throw new DatabaseError(error.message);
    }
    throw error;
  }

  await runPostCommitProjection("workspace_create", () =>
    reconcileTeamWorkspaceRelationships({
      workspaceIds: [workspace.id],
      workspaceTeamGrants: (teamIds ?? []).map((teamId) => ({ teamId, workspaceId: workspace.id })),
    })
  );
  // ADR-0068: the database triggers gave the workspace its default kit (a fresh one, or the Organization
  // default kit with this workspace added) and queued its projection; projecting it now lets the
  // workspace's first survey use it without waiting for the outbox.
  const { defaultBrandKitId } = workspace;
  if (defaultBrandKitId) {
    await runPostCommitProjection("workspace_create_brand_kit", () =>
      reconcileBrandKitRelationships({ brandKitIds: [defaultBrandKitId] })
    );
  }

  return workspace;
};

type TWorkspaceDeletionDbClient = Prisma.TransactionClient;

const deleteWorkspaceRecord = async (db: TWorkspaceDeletionDbClient, workspaceId: string) => {
  // The row lock first: a kit save naming this workspace's files waits for it, or this waits for that save.
  await db.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId} FOR UPDATE`;
  // Lock the surveys before marking the email audit and cascading their responses: a survey reset holds
  // its survey FOR KEY SHARE before it deletes responses and marks their audit, so the two serialize on
  // the survey row instead of deadlocking on response and audit rows taken in opposite orders.
  const surveys = await db.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Survey" WHERE "workspaceId" = ${workspaceId} ORDER BY "id" FOR UPDATE
  `;
  const surveyIds = surveys.map(({ id }) => id);
  const feedbackDirectoryAssignments = await db.feedbackDirectoryWorkspace.findMany({
    where: { workspaceId },
    select: { feedbackDirectoryId: true, workspaceId: true },
  });
  await requestEmailAuditErasureRequired({ workspaceId }, db);
  const selectedKits = await db.brandKitWorkspace.findMany({
    where: { workspaceId },
    select: { brandKitId: true },
  });
  const workspace = await db.workspace.delete({
    where: {
      id: workspaceId,
    },
    // legacyEnvironmentId rides along on the deleted row so storage cleanup has the legacy prefix
    // after the row is gone. It is not part of selectWorkspace because no other caller needs it.
    select: { ...selectWorkspace, legacyEnvironmentId: true },
  });
  await enqueueWorkspaceDeletionCleanups(db, {
    organizationId: workspace.organizationId,
    workspaceId,
    surveyIds,
  });
  const deletedBrandKitIds = await deleteOrphanedBrandKits(
    db,
    selectedKits.map(({ brandKitId }) => brandKitId)
  );

  // An upgraded kit's logo is filed under the workspace it came from; a kit that survives the workspace
  // keeps showing it, so those files stay when the workspace's files go, recorded for the storage route.
  // A kit save that adds a reference to them holds the workspace row FOR KEY SHARE
  // (`lockKitImageWorkspaces`); the row lock taken first in this transaction makes it commit before this
  // read or wait and find the workspace gone.
  const keptFileKeys = await retainKitReferencedFiles(db, {
    organizationId: workspace.organizationId,
    storageIds: [workspace.id, ...(workspace.legacyEnvironmentId ? [workspace.legacyEnvironmentId] : [])],
  });

  return {
    feedbackDirectoryAssignments,
    workspace: toWorkspace(workspace),
    deletedBrandKitIds,
    keptFileKeys,
  };
};

/**
 * Of the kits that were selected for a deleted workspace, delete those it leaves available nowhere and
 * used by nothing: no selected workspace left, no survey, not a Workspace default kit, not the
 * Organization default kit. Nobody could pick them again, and they would count toward the plan's kits.
 * Kits available in all workspaces, and kits something still uses (a copied survey keeps its kit,
 * ADR-0067), stay. Returns the deleted kits, whose images go after the commit.
 */
const deleteOrphanedBrandKits = async (
  db: TWorkspaceDeletionDbClient,
  brandKitIds: string[]
): Promise<string[]> => {
  if (brandKitIds.length === 0) return [];
  const orphaned = await db.brandKit.findMany({
    where: {
      id: { in: brandKitIds },
      availability: "workspaces",
      workspaces: { none: {} },
      surveys: { none: {} },
      defaultForWorkspaces: { none: {} },
      defaultForOrganization: { is: null },
    },
    select: { id: true },
  });
  const ids = orphaned.map(({ id }) => id);
  if (ids.length > 0) await db.brandKit.deleteMany({ where: { id: { in: ids } } });
  return ids;
};

const completeWorkspaceDeletion = async (
  workspaceId: string,
  {
    feedbackDirectoryAssignments,
    workspace,
    deletedBrandKitIds,
    keptFileKeys,
  }: Awaited<ReturnType<typeof deleteWorkspaceRecord>>
) => {
  await runPostCommitProjection("workspace_delete", () =>
    reconcileTeamWorkspaceRelationships({ workspaceIds: [workspaceId] })
  );
  await runPostCommitProjection("workspace_delete_feedback_directory_cleanup", () =>
    reconcileFeedbackDirectoryRelationships({ assignments: feedbackDirectoryAssignments })
  );
  // ENG-3703: the client routes serve this state without looking the workspace up.
  await invalidateWorkspaceStates([workspaceId], "workspace deletion");

  await deleteWorkspaceFilesBestEffort(workspace, keptFileKeys);
  // Decision 4: a deleted kit's images go with it.
  await Promise.all(deletedBrandKitIds.map((brandKitId) => deleteBrandKitFilesBestEffort(brandKitId)));

  return workspace;
};

const throwWorkspaceDeletionError = (error: unknown): never => {
  if (isPrismaKnownRequestError(error)) {
    throw new DatabaseError(error.message);
  }

  throw error;
};

export const deleteWorkspace = async (workspaceId: string): Promise<TWorkspace> => {
  try {
    const deletion = await prisma.$transaction((tx) => deleteWorkspaceRecord(tx, workspaceId), {
      timeout: 60_000,
    });
    return await completeWorkspaceDeletion(workspaceId, deletion);
  } catch (error) {
    return throwWorkspaceDeletionError(error);
  }
};

export const deleteWorkspaceIfNotLast = async (
  workspaceId: string,
  organizationId: string
): Promise<TWorkspace> => {
  try {
    const deletion = await prisma.$transaction(
      async (tx) => {
        // Lock every workspace in a stable order. Concurrent deletion requests for the organization
        // then serialize, so the second request sees the first deletion before evaluating the guard.
        const workspaces = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "Workspace"
        WHERE "organizationId" = ${organizationId}
        ORDER BY "id"
        FOR UPDATE
      `;

        if (!workspaces.some((workspace) => workspace.id === workspaceId)) {
          throw new ResourceNotFoundError("workspace", workspaceId);
        }

        if (workspaces.length <= 1) {
          throw new OperationNotAllowedError("You can't delete the last workspace.");
        }

        return deleteWorkspaceRecord(tx, workspaceId);
      },
      { timeout: 60_000 }
    );

    return await completeWorkspaceDeletion(workspaceId, deletion);
  } catch (error) {
    return throwWorkspaceDeletionError(error);
  }
};

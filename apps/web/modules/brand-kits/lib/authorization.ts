import "server-only";
import { prisma } from "@formbricks/database";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { type TAuthorizationActor, assertCan, can } from "@/lib/authorization";
import { getMcpGrantForActor, recordAuthorizationCheckIssued } from "@/lib/authorization/context";
import { isMcpReachMissingFromSchema, toMcpGrantSubject } from "@/lib/authorization/mcp-reach";
import { normalizeAuthorizationOperationalError } from "@/lib/authorization/operational-error";
import { reconcileBrandKitRelationships } from "@/lib/authzed/brand-kit";
import { getAuthzedClient } from "@/lib/authzed/client";
import { assertAuthzedProjectionFreshness } from "@/lib/authzed/outbox-freshness";
import { runPostCommitProjection } from "@/lib/authzed/projection-boundary";
import { MCP_REACH_PERMISSION } from "@/lib/authzed/relationship-map";

/**
 * Who may manage a brand kit, and in which workspaces it can be used (ADR-0066). Every decision is
 * SpiceDB's (ADR-0018); PostgreSQL only resolves the tenant first, so a kit of another organization, or
 * one that doesn't exist, is not found rather than forbidden.
 *
 * - Manage (create, edit, set availability, delete, set the Organization default kit): `brandKit.manage`,
 *   the organization's owners and managers. Never an API key: the v3 API admits keys through their
 *   organization access instead (`app/api/v3/brand-kits/lib/access.ts`, ADR-0066).
 * - Use in a workspace (a survey's kit, a picker): `workspace.write` on that workspace, and the kit's
 *   `available_in` for that workspace, or its organization for a kit available in all workspaces.
 * - Set a Workspace default kit: use, plus `workspace.manage`.
 *
 * Errors: `ResourceNotFoundError` (404) for an unknown kit or workspace, or a kit of another organization;
 * `AuthorizationError` (403) otherwise.
 */

const BRAND_KIT_OBJECT_TYPE = "brand_kit";
const AVAILABLE_IN_PERMISSION = "available_in";

type TBrandKitUse = Readonly<{
  actor: TAuthorizationActor;
  brandKitId: string;
  workspaceId: string;
}>;

/** Throws `AuthorizationError` unless `actor` may manage the kit (owners and managers of its organization). */
export const assertCanManageBrandKit = async (
  actor: TAuthorizationActor,
  brandKitId: string
): Promise<void> => {
  const kit = await prisma.brandKit.findUnique({ where: { id: brandKitId }, select: { id: true } });
  if (!kit) throw new ResourceNotFoundError("BrandKit", brandKitId);
  await assertCan(actor, "brandKit.manage", { type: "brandKit", id: brandKitId });
};

/**
 * Whether `actor` may manage the kits of an organization: create a kit, or edit any of its kits. The same
 * decision as `assertCanManageBrandKit` for an organization with no kit yet.
 */
export const canManageBrandKits = (actor: TAuthorizationActor, organizationId: string): Promise<boolean> =>
  actor.type === "apiKey"
    ? Promise.resolve(false)
    : can(actor, "organization.manage", { type: "organization", id: organizationId });

/** The kit's and the workspace's organizations; not found unless both exist in the same organization. */
const resolveSameOrganization = async (
  brandKitId: string,
  workspaceId: string
): Promise<Readonly<{ organizationId: string }>> => {
  const [kit, workspace] = await Promise.all([
    prisma.brandKit.findUnique({ where: { id: brandKitId }, select: { organizationId: true } }),
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { organizationId: true } }),
  ]);
  if (!workspace) throw new ResourceNotFoundError("Workspace", workspaceId);
  if (kit?.organizationId !== workspace.organizationId)
    throw new ResourceNotFoundError("BrandKit", brandKitId);
  return { organizationId: workspace.organizationId };
};

/**
 * Whether the kit is available in the workspace, asked of SpiceDB: `brand_kit#available_in` with the
 * workspace as subject (selected workspaces) and with its organization (all workspaces), in one round
 * trip. A kit whose projection has not landed yet is available nowhere (fail closed).
 */
const isBrandKitAvailableIn = async (
  brandKitId: string,
  workspaceId: string,
  organizationId: string
): Promise<boolean> => {
  recordAuthorizationCheckIssued();
  try {
    await assertAuthzedProjectionFreshness();
    const resource = { objectId: brandKitId, objectType: BRAND_KIT_OBJECT_TYPE };
    const decisions = await getAuthzedClient().checkPermissionBatch([
      {
        permission: AVAILABLE_IN_PERMISSION,
        resource,
        subject: { objectId: workspaceId, objectType: "workspace" },
      },
      {
        permission: AVAILABLE_IN_PERMISSION,
        resource,
        subject: { objectId: organizationId, objectType: "organization" },
      },
    ]);
    return decisions.includes(true);
  } catch (error) {
    throw normalizeAuthorizationOperationalError(error, "authorization_check");
  }
};

/**
 * Throws unless `actor` may use the kit in the workspace: a survey of that workspace may be saved with it,
 * and a picker there may offer it. `workspace.write` first, so a reader learns nothing about the kit.
 */
export const assertCanUseBrandKit = async ({
  actor,
  brandKitId,
  workspaceId,
}: TBrandKitUse): Promise<void> => {
  const { organizationId } = await resolveSameOrganization(brandKitId, workspaceId);
  await assertCan(actor, "workspace.write", { type: "workspace", id: workspaceId });
  if (!(await isBrandKitAvailableIn(brandKitId, workspaceId, organizationId))) {
    throw new AuthorizationError("Brand kit is not available in this workspace");
  }
};

/** Throws unless `actor` may make the kit the workspace's Workspace default kit: use, and workspace manage. */
export const assertCanSetWorkspaceDefaultBrandKit = async (use: TBrandKitUse): Promise<void> => {
  await assertCanUseBrandKit(use);
  await assertCan(use.actor, "workspace.manage", { type: "workspace", id: use.workspaceId });
};

const lookupAvailableBrandKitIds = async (
  subject: Readonly<{ objectId: string; objectType: "organization" | "workspace" }>
): Promise<ReadonlyArray<string>> =>
  (
    await getAuthzedClient().lookupResources({
      permission: AVAILABLE_IN_PERMISSION,
      resourceType: BRAND_KIT_OBJECT_TYPE,
      subject,
    })
  ).resourceIds;

export type TUsableBrandKit = Readonly<{ id: string; name: string }>;

/**
 * The kits `actor` may use in the workspace, by name, for a picker: none unless `actor` can write in the
 * workspace, else every kit SpiceDB lists as available there (selected for the workspace, or available in
 * all workspaces of its organization), intersected with the organization's kits in PostgreSQL.
 */
export const listUsableBrandKits = async ({
  actor,
  workspaceId,
}: Readonly<{ actor: TAuthorizationActor; workspaceId: string }>): Promise<
  ReadonlyArray<TUsableBrandKit>
> => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { organizationId: true },
  });
  if (!workspace) throw new ResourceNotFoundError("Workspace", workspaceId);
  if (!(await can(actor, "workspace.write", { type: "workspace", id: workspaceId }))) return [];

  recordAuthorizationCheckIssued();
  let availableIds: ReadonlyArray<string>;
  try {
    await assertAuthzedProjectionFreshness();
    const [selected, everywhere] = await Promise.all([
      lookupAvailableBrandKitIds({ objectId: workspaceId, objectType: "workspace" }),
      lookupAvailableBrandKitIds({ objectId: workspace.organizationId, objectType: "organization" }),
    ]);
    availableIds = [...new Set([...selected, ...everywhere])];
  } catch (error) {
    throw normalizeAuthorizationOperationalError(error, "authorization_list");
  }
  if (availableIds.length === 0) return [];

  return prisma.brandKit.findMany({
    where: { id: { in: [...availableIds] }, organizationId: workspace.organizationId },
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
};

/**
 * Project kits right after the write that changed them commits, so the change is usable without waiting
 * for the outbox (which delivers it anyway). For kit writes (ENG-7662) and availability changes. Never
 * throws: a failure is logged and left to the outbox.
 */
export const projectBrandKitsAfterCommit = (brandKitIds: ReadonlyArray<string>): Promise<void> =>
  runPostCommitProjection("brand_kit_write", () => reconcileBrandKitRelationships({ brandKitIds }));

/**
 * What an MCP grant limited to selected workspaces lets its client read of an organization's kits
 * (ENG-7674, ADR-0066): the organization's workspaces it reaches, and the kits available in one of them —
 * selected for it, or available in all workspaces. `canManage` is the user's own role
 * (`organization#manage`: owners and managers), asked without the grant; the grant's part is the reach.
 */
export type TBrandKitMcpReach = Readonly<{
  canManage: boolean;
  workspaceIds: ReadonlySet<string>;
  brandKitIds: ReadonlySet<string>;
}>;

const reachingNothing = (canManage: boolean): TBrandKitMcpReach => ({
  canManage,
  workspaceIds: new Set(),
  brandKitIds: new Set(),
});

const lookupMcpReach = async (
  grantId: string,
  resourceType: "workspace" | typeof BRAND_KIT_OBJECT_TYPE
): Promise<ReadonlyArray<string>> =>
  (
    await getAuthzedClient().lookupResources({
      permission: MCP_REACH_PERMISSION,
      resourceType,
      subject: toMcpGrantSubject(grantId),
    })
  ).resourceIds;

/**
 * `null` unless the request holds `actor` to an MCP grant that reaches some workspaces of the organization
 * but not the organization itself; `can()` decides every other caller, as everywhere else.
 *
 * Why not `can()`: kits are decided on their organization's node, which such a grant never reaches, and
 * the graph has no edge from an organization to its workspaces, so `brand_kit#mcp_reach` can't say that a
 * grant reaching one workspace reaches a kit available in all of them. So the reach is assembled here: the
 * grant's workspaces of this organization (`workspace#mcp_reach`), the kits `brand_kit#mcp_reach` gives
 * (selected for one of its workspaces), and, when it reaches at least one workspace here, the
 * organization's all-workspaces kits. For reads only: a kit write still needs the organization.
 */
export const resolveBrandKitMcpReach = async (
  actor: TAuthorizationActor,
  organizationId: string
): Promise<TBrandKitMcpReach | null> => {
  const grant = getMcpGrantForActor(actor);
  if (!grant) return null;

  recordAuthorizationCheckIssued();
  const organization = { objectId: organizationId, objectType: "organization" };
  let canManage: boolean;
  let reachedWorkspaceIds: ReadonlyArray<string>;
  let selectedKitIds: ReadonlyArray<string>;
  try {
    await assertAuthzedProjectionFreshness();
    const [decisions, workspaceIds, kitIds] = await Promise.all([
      getAuthzedClient().checkPermissionBatch([
        { permission: "manage", resource: organization, subject: { objectId: actor.id, objectType: "user" } },
        { permission: MCP_REACH_PERMISSION, resource: organization, subject: toMcpGrantSubject(grant.id) },
      ]),
      lookupMcpReach(grant.id, "workspace"),
      lookupMcpReach(grant.id, BRAND_KIT_OBJECT_TYPE),
    ]);
    if (decisions[1] === true) return null;
    canManage = decisions[0] === true;
    reachedWorkspaceIds = workspaceIds;
    selectedKitIds = kitIds;
  } catch (error) {
    // On the previous release's schema the grant reaches nothing, as `can()` treats it.
    if (isMcpReachMissingFromSchema(error)) return reachingNothing(false);
    throw normalizeAuthorizationOperationalError(error, "authorization_check");
  }

  const workspaces = await prisma.workspace.findMany({
    where: { id: { in: [...reachedWorkspaceIds] }, organizationId },
    select: { id: true },
  });
  if (workspaces.length === 0) return reachingNothing(canManage);

  let everywhereKitIds: ReadonlyArray<string>;
  try {
    everywhereKitIds = await lookupAvailableBrandKitIds({
      objectId: organizationId,
      objectType: "organization",
    });
  } catch (error) {
    throw normalizeAuthorizationOperationalError(error, "authorization_list");
  }
  return {
    canManage,
    workspaceIds: new Set(workspaces.map(({ id }) => id)),
    brandKitIds: new Set([...selectedKitIds, ...everywhereKitIds]),
  };
};

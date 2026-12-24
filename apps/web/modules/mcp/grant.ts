import { AUTH_REQUEST_MAX_ENTRIES } from "@/modules/auth/lib/auth-request-bounds";
import {
  MCP_PERMISSIONS,
  type TMcpAccessLevel,
  type TMcpPermission,
  type TMcpPermissionRequirement,
  isMcpPermissionOfferedForAccess,
} from "./permissions";

/**
 * A grant (GLOSSARY.md "Grant", ADR-0041): what one user allows one MCP client to do. Stored by Formbricks
 * (`grant-store.ts`), read on every MCP request, and capped by the client's OAuth scopes.
 *
 * This module is the grant's pure half: its shape, how a requested set of scopes becomes one, and whether
 * it covers what a tool needs. No I/O, so the guard, authentication and the consent hook share one
 * definition.
 */

/**
 * Which organizations and workspaces a grant reaches (GLOSSARY.md "Organization & workspace access"):
 * All access, Only selected organizations (and every workspace in them, later ones included), or Only
 * selected workspaces. Enforced in SpiceDB through `can()` (ADR-0042).
 */
export type TMcpGrantAccess = "all" | "organizations" | "workspaces";

/** A grant's organization & workspace access with what it selects. */
export type TMcpGrantAccessSelection =
  | { access: "all" }
  | { access: "organizations"; organizationIds: string[] }
  | { access: "workspaces"; workspaceIds: string[] };

/**
 * The columns a grant's organization & workspace access is read from, for a Prisma `select` on `McpGrant`.
 * Every reader of a stored grant's access selects these and maps them with
 * {@link readMcpGrantAccessSelection}, so the rows are read and interpreted in one place.
 */
export const MCP_GRANT_ACCESS_SELECT = {
  access: true,
  organizations: { select: { organizationId: true }, orderBy: { organizationId: "asc" } },
  workspaces: { select: { workspaceId: true }, orderBy: { workspaceId: "asc" } },
} as const;

/** A row as {@link MCP_GRANT_ACCESS_SELECT} reads it. */
export type TMcpGrantAccessRow = {
  access: TMcpGrantAccess;
  organizations: ReadonlyArray<{ organizationId: string }>;
  workspaces: ReadonlyArray<{ workspaceId: string }>;
};

/**
 * A stored grant's organization & workspace access. Only the selection its mode reads: a stray row of the
 * other kind reaches nothing (ADR-0042), so it is not projected, shown or audited either.
 */
export const readMcpGrantAccessSelection = (row: TMcpGrantAccessRow): TMcpGrantAccessSelection => {
  switch (row.access) {
    case "all":
      return { access: "all" };
    case "organizations":
      return {
        access: "organizations",
        organizationIds: row.organizations.map(({ organizationId }) => organizationId),
      };
    case "workspaces":
      return { access: "workspaces", workspaceIds: row.workspaces.map(({ workspaceId }) => workspaceId) };
  }
  throw new Error("Unhandled MCP grant access", { cause: row.access satisfies never });
};

/**
 * The most organizations or workspaces one grant selects. It is as many as an `/api/auth` request may
 * carry in one list (`AUTH_REQUEST_MAX_ENTRIES`), because the consent screen sends the selection in the
 * request body and that guard refuses a longer one before this parser sees it. The two must not drift:
 * a higher value here would be unreachable on the consent screen.
 */
export const MAX_MCP_GRANT_SELECTIONS = AUTH_REQUEST_MAX_ENTRIES;

/**
 * The longest organization or workspace id a grant's selection takes: far above a cuid, and the bound the
 * Edit route's body schema checks at the boundary too.
 */
export const MAX_MCP_GRANT_SELECTION_ID_LENGTH = 255;

/** What a consent request or an Edit chose: the permissions, and the access when it names one. */
export type TRequestedMcpGrant = { permissions: TMcpGrantPermissions; access?: TMcpGrantAccessSelection };

/** An access level per permission. A permission that is absent has No access. */
export type TMcpGrantPermissions = Partial<Record<TMcpPermission, Exclude<TMcpAccessLevel, "none">>>;

/** What a request carries of its grant: enough to decide every tool call without another read. */
export type TMcpGrant = { access: TMcpGrantAccess; permissions: TMcpGrantPermissions };

const RANK: Record<TMcpAccessLevel, number> = { none: 0, read: 1, write: 2 };

const isOfferedLevel = (permission: TMcpPermission, level: unknown): level is "read" | "write" =>
  (level === "read" || level === "write") &&
  (MCP_PERMISSIONS[permission].levels as readonly string[]).includes(level);

/**
 * Reads a stored permission map. Fails closed entry by entry: an unknown permission, or a level the
 * permission does not offer, is dropped (No access) rather than trusted, so a corrupt or hand-edited row
 * can only ever give less.
 */
export const parseMcpGrantPermissions = (value: unknown): TMcpGrantPermissions => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const permissions: TMcpGrantPermissions = {};
  for (const [permission, level] of Object.entries(value)) {
    if (!Object.hasOwn(MCP_PERMISSIONS, permission)) continue;
    if (isOfferedLevel(permission as TMcpPermission, level)) {
      permissions[permission as TMcpPermission] = level;
    }
  }
  return permissions;
};

/**
 * The grant a client's requested scopes ask for: every permission whose scope family the scopes hold,
 * at that family's level (`<family>:write` gives Write, `<family>:read` Read), capped at the highest level
 * the permission offers. What Allow saves until the consent screen lets the user pick (ENG-7150).
 */
export const getMcpGrantPermissionsForScopes = (scopes: readonly string[]): TMcpGrantPermissions => {
  const held = new Set(scopes);
  const permissions: TMcpGrantPermissions = {};
  for (const [permission, { scopeFamily, levels }] of Object.entries(MCP_PERMISSIONS)) {
    const offered: readonly string[] = levels;
    if (held.has(`${scopeFamily}:write`)) {
      permissions[permission as TMcpPermission] = offered.includes("write") ? "write" : "read";
    } else if (held.has(`${scopeFamily}:read`)) {
      permissions[permission as TMcpPermission] = "read";
    }
  }
  return permissions;
};

/**
 * The permissions that came with grants (Tags, and the Audience category), and Contact directories. A
 * grant nobody chose on a consent screen never gives them, whatever the scopes (spec stories 40-41): the
 * migration's grants for connections made before grants, and the grants of `skipConsent` clients, which are
 * never shown one. Such a grant is All access, so Contact directories on it would reach every directory of
 * every organization of the user's (ENG-7746).
 */
const PERMISSIONS_ONLY_A_USER_GIVES: ReadonlySet<TMcpPermission> = new Set([
  "knowledgeGraphs",
  "tags",
  "contacts",
  "contactAttributes",
  "segments",
  "actionClasses",
  "contactDirectories",
]);

/**
 * The grant a connection gets without a consent screen: what its scopes give
 * ({@link getMcpGrantPermissionsForScopes}), with Tags, Audience, Contact directories and Knowledge Graphs at No access. The rule the grant
 * migration applied to every connection made before grants.
 */
export const getUnconsentedMcpGrantPermissions = (scopes: readonly string[]): TMcpGrantPermissions =>
  Object.fromEntries(
    Object.entries(getMcpGrantPermissionsForScopes(scopes)).filter(
      ([permission]) => !PERMISSIONS_ONLY_A_USER_GIVES.has(permission as TMcpPermission)
    )
  );

const readPermissions = (requested: unknown): TMcpGrantPermissions | null => {
  if (typeof requested !== "object" || requested === null || Array.isArray(requested)) return null;
  const entries = Object.entries(requested);
  if (entries.length === 0) return null;
  const permissions: TMcpGrantPermissions = {};
  for (const [permission, level] of entries) {
    if (!Object.hasOwn(MCP_PERMISSIONS, permission)) return null;
    if (!isOfferedLevel(permission as TMcpPermission, level)) return null;
    permissions[permission as TMcpPermission] = level;
  }
  return permissions;
};

/** A non-empty, bounded list of ids, deduplicated and sorted; `null` for anything else. */
const readSelection = (ids: unknown): string[] | null => {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_MCP_GRANT_SELECTIONS) return null;
  if (
    !ids.every(
      (id): id is string =>
        typeof id === "string" && id.length > 0 && id.length <= MAX_MCP_GRANT_SELECTION_ID_LENGTH
    )
  ) {
    return null;
  }
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
};

const ACCESS_FIELDS = ["access", "organizationIds", "workspaceIds"] as const;

/**
 * Reads the organization & workspace access a request names: `access` and, for a selection, the
 * matching non-empty id list and no other. `undefined` when the request names none, `null` when what it
 * names is not one the editor could have sent.
 */
const readAccess = (value: Record<string, unknown>): TMcpGrantAccessSelection | null | undefined => {
  if (!ACCESS_FIELDS.some((field) => Object.hasOwn(value, field))) return undefined;
  const { access, organizationIds, workspaceIds } = value;
  switch (access) {
    case "all":
      return organizationIds === undefined && workspaceIds === undefined ? { access } : null;
    case "organizations": {
      const ids = workspaceIds === undefined ? readSelection(organizationIds) : null;
      return ids ? { access, organizationIds: ids } : null;
    }
    case "workspaces": {
      const ids = organizationIds === undefined ? readSelection(workspaceIds) : null;
      return ids ? { access, workspaceIds: ids } : null;
    }
    default:
      return null;
  }
};

/**
 * Reads the grant a consent request or an Edit chose (`mcp_grant` beside `accept` on
 * `POST /oauth2/consent`, the body of `PATCH /api/internal/mcp-grants/{clientId}`):
 * `{ permissions: { <permission>: "read" | "write" }, access?, organizationIds? | workspaceIds? }`.
 * Unlike {@link parseMcpGrantPermissions}, which reads a stored row and drops what it doesn't know, this
 * refuses the whole request (`null`) on anything it doesn't expect: an unknown field or permission, a
 * level the permission doesn't offer, a grant that gives nothing, a selection with nothing picked, or one
 * over {@link MAX_MCP_GRANT_SELECTIONS}, none of which the editor sends.
 */
export const parseRequestedMcpGrant = (value: unknown): TRequestedMcpGrant | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  if (
    Object.keys(fields).some(
      (key) => key !== "permissions" && !(ACCESS_FIELDS as readonly string[]).includes(key)
    )
  ) {
    return null;
  }
  const permissions = readPermissions(fields.permissions);
  if (!permissions) return null;
  const access = readAccess(fields);
  if (access === null) return null;
  return access ? { permissions, access } : { permissions };
};

/**
 * `permissions` held to `cap`: each permission at the lower of the two levels, and dropped (No access)
 * when the cap gives it nothing. The cap is what the client's scopes ask for
 * ({@link getMcpGrantPermissionsForScopes}), since scopes only ever cap a grant (ADR-0041). The consent
 * hook saves a chosen grant through this, so a request can never give more than the client asked for.
 */
export const capMcpGrantPermissions = (
  permissions: TMcpGrantPermissions,
  cap: TMcpGrantPermissions
): TMcpGrantPermissions => {
  const capped: TMcpGrantPermissions = {};
  for (const [permission, level] of Object.entries(permissions) as [
    TMcpPermission,
    Exclude<TMcpAccessLevel, "none">,
  ][]) {
    const limit = cap[permission];
    if (!limit) continue;
    capped[permission] = RANK[level] <= RANK[limit] ? level : limit;
  }
  return capped;
};

/** True when the grant gives nothing: Allow and Save are disabled, and a save never stores one. */
export const isMcpGrantEmpty = (permissions: TMcpGrantPermissions): boolean =>
  Object.keys(permissions).length === 0;

/**
 * True when no permission in `permissions` goes above `cap`. Authorized apps' Edit refuses a grant that
 * fails this rather than capping it, since the editor never offers a level above the cap (ADR-0041).
 */
export const isMcpGrantWithinCap = (permissions: TMcpGrantPermissions, cap: TMcpGrantPermissions): boolean =>
  (Object.entries(permissions) as [TMcpPermission, Exclude<TMcpAccessLevel, "none">][]).every(
    ([permission, level]) => RANK[level] <= RANK[cap[permission] ?? "none"]
  );

/**
 * `permissions` without what a grant with `access` can't hold: a grant that selects workspaces never
 * holds a whole-organization permission such as Contact directories (ADR 0042). Every grant write goes
 * through this (`writeMcpGrant`), so a stored grant never claims one.
 */
export const restrictMcpGrantPermissionsToAccess = (
  permissions: TMcpGrantPermissions,
  access: TMcpGrantAccess
): TMcpGrantPermissions =>
  Object.fromEntries(
    Object.entries(permissions).filter(([permission]) =>
      isMcpPermissionOfferedForAccess(permission as TMcpPermission, access)
    )
  );

/**
 * True when the grant gives the requirement's permission at least the level it needs, and the grant's
 * organization & workspace access can hold that permission at all.
 */
export const mcpGrantAllows = (grant: TMcpGrant, { permission, level }: TMcpPermissionRequirement): boolean =>
  isMcpPermissionOfferedForAccess(permission, grant.access) &&
  RANK[grant.permissions[permission] ?? "none"] >= RANK[level];

const LEVEL_NAMES = { read: "Read", write: "Write" } as const;

/** "Surveys: Write", the way the docs and the "not permitted" error name a requirement. */
export const describeMcpPermissionRequirement = ({ permission, level }: TMcpPermissionRequirement): string =>
  `${MCP_PERMISSIONS[permission].name}: ${LEVEL_NAMES[level]}`;

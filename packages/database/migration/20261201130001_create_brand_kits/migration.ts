import { createId } from "@paralleldrive/cuid2";
import { logger } from "@formbricks/logger";
import type { MigrationScript } from "../../src/scripts/migration-runner";

const CHUNK_SIZE = 1000;

/**
 * The app's `BRAND_KIT_ORGANIZATION_LIMIT` (apps/web/modules/brand-kits/types.ts), repeated because a
 * migration can't import from the app. Keep the two equal.
 */
const ORGANIZATION_KIT_LIMIT = 100;

/** `brand_kit_free_name` in the schema step: the longest kit name, in characters. */
const NAME_MAX_LENGTH = 100;

/** `name` may be read cut, but always past the limit when the full name is. */
type TWorkspaceRow = { id: string; organizationId: string; name: string };

/** Cuts a name to at most `max` characters (code points, like PostgreSQL's `left`), and trims it. */
const cutName = (name: string, max: number): string => [...name].slice(0, max).join("").trim();

/** The name a workspace's kit starts from: its name cut to the limit, or "Brand kit" when that is empty. */
export const brandKitBaseName = (workspaceName: string): string =>
  cutName(workspaceName, NAME_MAX_LENGTH) || "Brand kit";

/**
 * Each kit is named after its workspace, cut to 100 characters. Workspace names are unique per
 * organization and kit names must be too, so only a cut, or a kit that already has the name, can clash:
 * names that fit come first and keep their workspace's name, and a name already taken gets " (2)",
 * " (3)"…, in the order given. `taken` holds each organization's kit names, and gets the new ones.
 */
export const nameBrandKits = (
  workspaces: TWorkspaceRow[],
  taken: Map<string, Set<string>>
): Map<string, string> => {
  const candidates = workspaces.map((workspace, order) => {
    const base = brandKitBaseName(workspace.name);
    return { ...workspace, base, cut: base !== workspace.name, order };
  });
  candidates.sort((a, b) => Number(a.cut) - Number(b.cut) || a.order - b.order);

  const names = new Map<string, string>();
  for (const { id, organizationId, base } of candidates) {
    const takenInOrg = taken.get(organizationId) ?? new Set<string>();
    taken.set(organizationId, takenInOrg);
    let name = base;
    let n = 2;
    while (takenInOrg.has(name)) {
      const suffix = ` (${n})`;
      name = cutName(base, NAME_MAX_LENGTH - suffix.length) + suffix;
      n += 1;
    }
    takenInOrg.add(name);
    names.set(id, name);
  }
  return names;
};

/**
 * ENG-7660 (ADR-0065): turns each workspace's theme, logo and custom CSS into a brand kit named after the
 * workspace (`nameBrandKits`), available only in that workspace and set as its Workspace default kit.
 *
 * - The styling is copied unchanged, so the kit's lock (`allowStyleOverwrite`) is the workspace's old
 *   "Allow survey-level styling", and the fields ENG-7488 lists as unused come along as they are.
 * - The logo is the one link surveys show today: an API-set `styling.logo` with a url, else the workspace
 *   logo column. `styling.isLogoHidden` stays in the styling and keeps hiding it.
 * - The CSS and its previous revision are copied, and the organization's favicon goes into every kit.
 *
 * Then an organization with exactly one workspace gets that workspace's kit as its Organization default
 * kit. So does one whose kits reach the organization limit: a new workspace without an Organization
 * default kit gets a fresh one, which the limit refuses, and every kit here is some workspace's default,
 * so none could be deleted to make room. Its oldest workspace's kit is the default (ties by id). Other
 * organizations get none.
 *
 * Workspaces are read by id in chunks (a keyset cursor), and the copy happens in SQL, so the CSS (up to
 * ~400 KB per workspace) never passes through here. Only workspaces still without a default kit are
 * touched, so a rerun converges and an empty database is a no-op. Kit ids are cuids made here, like the
 * app's: the API validates ids as cuid2.
 */
export const createBrandKits: MigrationScript = {
  type: "data",
  id: "q8v3m1zkx0c7rbn5t2yhd4ws",
  name: "20261201130001_create_brand_kits",
  run: async ({ tx }) => {
    let afterId = "";
    let kitsCreated = 0;
    for (;;) {
      // A workspace name has no length limit. One character past the limit is enough to tell a cut name.
      const workspaces = await tx.$queryRaw<TWorkspaceRow[]>`
        SELECT w."id", w."organizationId", left(w."name", ${NAME_MAX_LENGTH + 1}::INT) AS "name"
        FROM "Workspace" w
        WHERE w."id" > ${afterId} AND w."defaultBrandKitId" IS NULL
        ORDER BY w."id"
        LIMIT ${CHUNK_SIZE}
      `;
      if (workspaces.length === 0) break;
      afterId = workspaces[workspaces.length - 1].id;

      // Only the existing names a kit of this batch could clash with: its base name, or a prefix of it
      // followed by a " (n)" suffix. Not every kit name of the organization, so the names held per batch
      // don't grow with the workspaces already done.
      const existing = await tx.$queryRaw<{ organizationId: string; name: string }[]>`
        SELECT DISTINCT b."organizationId", b."name"
        FROM unnest(
          ${workspaces.map(({ organizationId }) => organizationId)}::TEXT[],
          ${workspaces.map(({ name }) => brandKitBaseName(name))}::TEXT[]
        ) AS c("organizationId", "base")
        JOIN "BrandKit" b ON b."organizationId" = c."organizationId"
        WHERE b."name" = c."base"
          OR (b."name" ~ ' \\(\\d+\\)$' AND starts_with(c."base", regexp_replace(b."name", ' \\(\\d+\\)$', '')))
      `;
      const taken = new Map<string, Set<string>>();
      for (const { organizationId, name } of existing) {
        taken.set(organizationId, (taken.get(organizationId) ?? new Set<string>()).add(name));
      }
      const names = nameBrandKits(workspaces, taken);

      const workspaceIds = workspaces.map(({ id }) => id);
      const kitIds = workspaceIds.map(() => createId());
      const kitNames = workspaceIds.map((id) => names.get(id)!);
      kitsCreated += await tx.$executeRaw`
        WITH input AS (
          SELECT * FROM unnest(${kitIds}::TEXT[], ${workspaceIds}::TEXT[], ${kitNames}::TEXT[])
            AS i("kitId", "workspaceId", "name")
        ),
        target AS (
          SELECT i."kitId", i."name", w."id" AS "workspaceId", w."organizationId", w."styling",
            CASE WHEN NULLIF(w."styling"->'logo'->>'url', '') IS NOT NULL THEN w."styling"->'logo' ELSE w."logo" END AS "logo",
            w."customCss", w."customCssPrevious", NULLIF(o."whitelabel"->>'faviconUrl', '') AS "faviconUrl"
          FROM input i
          JOIN "Workspace" w ON w."id" = i."workspaceId"
          JOIN "Organization" o ON o."id" = w."organizationId"
          WHERE w."defaultBrandKitId" IS NULL
        ),
        kits AS (
          INSERT INTO "BrandKit" ("id", "created_at", "updated_at", "name", "organizationId", "styling", "logo",
            "customCss", "customCssPrevious", "faviconUrl", "availability")
          SELECT "kitId", now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC', "name", "organizationId", "styling",
            "logo", "customCss", "customCssPrevious", "faviconUrl", 'workspaces'
          FROM target
          RETURNING "id"
        ),
        available AS (
          INSERT INTO "BrandKitWorkspace" ("brandKitId", "workspaceId")
          SELECT target."kitId", target."workspaceId" FROM target JOIN kits ON kits."id" = target."kitId"
        )
        UPDATE "Workspace" w SET "defaultBrandKitId" = target."kitId"
        FROM target WHERE w."id" = target."workspaceId"
      `;
    }

    const organizationDefaults = await tx.$executeRaw`
      UPDATE "Organization" o SET "defaultBrandKitId" = single."kitId"
      FROM (
        SELECT w."organizationId", min(w."defaultBrandKitId") AS "kitId"
        FROM "Workspace" w
        GROUP BY w."organizationId"
        HAVING count(*) = 1
      ) single
      WHERE o."id" = single."organizationId" AND o."defaultBrandKitId" IS NULL
    `;

    const overLimitDefaults = await tx.$executeRaw`
      UPDATE "Organization" o SET "defaultBrandKitId" = oldest."kitId"
      FROM (
        SELECT DISTINCT ON (w."organizationId") w."organizationId", w."defaultBrandKitId" AS "kitId"
        FROM "Workspace" w
        WHERE w."defaultBrandKitId" IS NOT NULL
        ORDER BY w."organizationId", w."created_at", w."id"
      ) oldest
      WHERE o."id" = oldest."organizationId"
        AND o."defaultBrandKitId" IS NULL
        AND (SELECT count(*) FROM "BrandKit" b WHERE b."organizationId" = o."id") >= ${ORGANIZATION_KIT_LIMIT}
    `;

    const [{ workspacesWithoutKit }] = await tx.$queryRaw<{ workspacesWithoutKit: number }[]>`
      SELECT count(*)::INT AS "workspacesWithoutKit" FROM "Workspace" WHERE "defaultBrandKitId" IS NULL
    `;

    logger.info(
      { kitsCreated, organizationDefaults, overLimitDefaults, workspacesWithoutKit },
      "Brand kits: created one per workspace"
    );
  },
};

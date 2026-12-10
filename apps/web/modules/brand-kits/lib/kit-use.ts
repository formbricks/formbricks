import "server-only";
import { BrandKitNotUsableError } from "./kit-errors";

/**
 * What the lock needs of a transaction: raw queries. A Prisma transaction client satisfies it, and so does
 * the `@formbricks/workflows` transaction port a workflow save runs in (ADR 0096).
 */
export type TBrandKitLockTransaction = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray, ...values: unknown[]) => PromiseLike<T>;
};

/** Whether a kit may be used in the workspace, or why not (`BrandKitNotUsableError`'s reasons). */
export type TBrandKitUseVerdict = "usable" | BrandKitNotUsableError["reason"];

/**
 * `lockBrandKitForUse` for several kits at once, as a workflow save that stores a kit on each Send email
 * step needs (ADR 0096): two statements whatever the number of kits. The share locks are taken in id
 * order, the order a kit delete locks the deleted kit and its replacement (`lockKitAndReplacement`), so a
 * write and a delete holding one kit each cannot deadlock. Resolves to each kit's verdict; nothing throws
 * for a kit that is not usable, so the caller decides what to do with it.
 */
export const lockBrandKitsForUse = async (
  tx: TBrandKitLockTransaction,
  { brandKitIds, workspaceId }: { brandKitIds: readonly string[]; workspaceId: string }
): Promise<Map<string, TBrandKitUseVerdict>> => {
  const ids = [...new Set(brandKitIds)];
  if (ids.length === 0) return new Map();

  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT k."id" FROM "BrandKit" k
    JOIN "Workspace" w ON w."id" = ${workspaceId} AND w."organizationId" = k."organizationId"
    WHERE k."id" = ANY(${ids})
    ORDER BY k."id"
    FOR SHARE OF k
  `;
  const lockedIds = locked.map(({ id }) => id);
  const usable =
    lockedIds.length === 0
      ? []
      : await tx.$queryRaw<{ id: string }[]>`
          SELECT k."id" FROM "BrandKit" k
          WHERE k."id" = ANY(${lockedIds})
            AND (
              k."availability" = 'all'
              OR EXISTS (
                SELECT 1 FROM "BrandKitWorkspace" bw
                WHERE bw."brandKitId" = k."id" AND bw."workspaceId" = ${workspaceId}
              )
            )
        `;
  const lockedSet = new Set(lockedIds);
  const usableSet = new Set(usable.map(({ id }) => id));
  const verdictOf = (id: string): TBrandKitUseVerdict => {
    if (usableSet.has(id)) return "usable";
    return lockedSet.has(id) ? "not_available" : "not_found";
  };
  return new Map(ids.map((id) => [id, verdictOf(id)]));
};

/**
 * The database half of "the kit is usable in this workspace" (ADR-0068), for a write that stores the kit
 * on a survey or as a Workspace default kit. Call it inside that write's transaction, before the write.
 * The SpiceDB check (`assertCanUseBrandKit`) runs before the transaction and stays the authorization; this
 * closes the window between it and the commit.
 *
 * It takes a share lock on the kit row, which waits for a save that narrows the kit's availability (that
 * save holds the row `FOR UPDATE`, `updateBrandKit`) and makes a later narrowing wait for this write, so
 * the two serialize: a narrowing that commits first is seen here and refused, and one that commits after
 * sees this write's survey or default and refuses itself. The availability is read by a second statement,
 * which in READ COMMITTED sees what the narrowing committed while this one waited.
 *
 * Throws `BrandKitNotUsableError`: `not_found` for a kit that is unknown or of another organization than
 * the workspace, `not_available` for a kit not available in the workspace.
 */
export const lockBrandKitForUse = async (
  tx: TBrandKitLockTransaction,
  { brandKitId, workspaceId }: { brandKitId: string; workspaceId: string }
): Promise<void> => {
  const verdict = (await lockBrandKitsForUse(tx, { brandKitIds: [brandKitId], workspaceId })).get(brandKitId);
  if (verdict !== "usable") throw new BrandKitNotUsableError(verdict ?? "not_found", brandKitId);
};

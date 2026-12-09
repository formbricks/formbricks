import "server-only";
import { BrandKitNotUsableError } from "./kit-errors";

/**
 * What the lock needs of a transaction: raw queries. A Prisma transaction client satisfies it, and so does
 * the `@formbricks/workflows` transaction port a workflow save runs in (ADR 0096).
 */
export type TBrandKitLockTransaction = {
  $queryRaw: <T = unknown>(query: TemplateStringsArray, ...values: unknown[]) => PromiseLike<T>;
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
  const [locked] = await tx.$queryRaw<{ id: string }[]>`
    SELECT k."id" FROM "BrandKit" k
    JOIN "Workspace" w ON w."id" = ${workspaceId} AND w."organizationId" = k."organizationId"
    WHERE k."id" = ${brandKitId}
    FOR SHARE OF k
  `;
  if (!locked) throw new BrandKitNotUsableError("not_found", brandKitId);

  const [usable] = await tx.$queryRaw<{ id: string }[]>`
    SELECT k."id" FROM "BrandKit" k
    WHERE k."id" = ${brandKitId}
      AND (
        k."availability" = 'all'
        OR EXISTS (
          SELECT 1 FROM "BrandKitWorkspace" bw
          WHERE bw."brandKitId" = k."id" AND bw."workspaceId" = ${workspaceId}
        )
      )
  `;
  if (!usable) throw new BrandKitNotUsableError("not_available", brandKitId);
};

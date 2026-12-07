import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { type TBrandKitProjectionRow, toBrandKitProjectionRow } from "./brand-kit-relationships";

/**
 * PostgreSQL reads behind the brand kit projection (ADR-0068), shared by the projector (`./brand-kit`)
 * and the backfill source so both derive the expected relationships from the same rows.
 *
 * Errors propagate: absence is what removes a relationship, so a failed read must never be mistaken for
 * "no row".
 */

type TBrandKitWhere = NonNullable<NonNullable<Parameters<typeof prisma.brandKit.findMany>[0]>["where"]>;

/** The global client, or a transaction's: the projector reads inside the transaction holding its locks. */
type TDb = Prisma.TransactionClient | typeof prisma;

/** The kits `where` selects, as projection rows, ordered by ID. */
export const readBrandKitProjectionRows = async (
  where: TBrandKitWhere,
  db: TDb = prisma
): Promise<ReadonlyArray<TBrandKitProjectionRow>> => {
  const kits = await db.brandKit.findMany({
    where,
    select: {
      availability: true,
      id: true,
      organizationId: true,
      workspaces: {
        select: { workspace: { select: { organizationId: true } }, workspaceId: true },
        orderBy: { workspaceId: "asc" },
      },
    },
    orderBy: { id: "asc" },
  });
  return kits.map(toBrandKitProjectionRow);
};

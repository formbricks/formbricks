import "server-only";
import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import type { TEmbeddedData, TEmbeddedDataDefaultValue } from "@formbricks/types/embedded-data";
import { EMBEDDED_DATA_LIBRARY_MAX_FIELDS } from "../limits";
import {
  EmbeddedDataLibraryFullError,
  type TCreateSharedEmbeddedDataInput,
  type TSharedEmbeddedData,
} from "../types";

/** What the library's single and bulk writes share: how a row is shaped, read back and counted. */

/** Columns a library row exposes. Mirrors `TSharedEmbeddedData` so a reader needs no second narrowing. */
export const SELECT_SHARED_FIELD = {
  id: true,
  createdAt: true,
  updatedAt: true,
  key: true,
  name: true,
  description: true,
  source: true,
  dataType: true,
  defaultValue: true,
  locked: true,
  surveyId: true,
  workspaceId: true,
} satisfies Prisma.EmbeddedDataSelect;

/**
 * Prisma distinguishes a JSON `null` from a SQL `NULL` on a nullable Json column, so "this field has
 * no default" has to be spelled out rather than passed as a bare `null` — same reason as
 * `reconcileEmbeddedData`'s helper of this name.
 */
export const toStoredDefaultValue = (
  defaultValue: TEmbeddedDataDefaultValue
): TEmbeddedDataDefaultValue | typeof Prisma.DbNull => defaultValue ?? Prisma.DbNull;

/**
 * A row read back from a `where` that already pinned `key: { not: null }` and `surveyId: null`.
 * Prisma cannot express that in its types, so the narrowing is asserted in exactly this one place
 * rather than at each call site.
 */
export const asSharedField = (row: TEmbeddedData): TSharedEmbeddedData => row as TSharedEmbeddedData;

/**
 * A prospective row, as `ZEmbeddedData` wants to see it.
 *
 * `createdAt` / `updatedAt` are stamped by Postgres, and `id` by `createId()` on the create path, so
 * validation has to be handed values for all three. None of them participates in a cross-field rule,
 * so supplying the real id and the current time is faithful for the columns that are checked.
 */
export const candidateRow = (row: Omit<TEmbeddedData, "createdAt" | "updatedAt">): TEmbeddedData => ({
  ...row,
  createdAt: new Date(),
  updatedAt: new Date(),
});

/**
 * The row a create would store, with the defaults for what the caller left out.
 *
 * The id is minted here rather than left to Postgres so the row that is validated is the row that is
 * written, id included. `surveyId: null` is the other half of what makes the row shared.
 */
export const newLibraryRow = (workspaceId: string, input: TCreateSharedEmbeddedDataInput): TEmbeddedData =>
  candidateRow({
    id: createId(),
    key: input.key,
    name: input.name,
    description: input.description ?? null,
    source: input.source,
    dataType: input.dataType ?? "string",
    defaultValue: input.defaultValue ?? null,
    locked: input.locked ?? false,
    surveyId: null,
    workspaceId,
  });

/** The columns a create writes for a row {@link newLibraryRow} built. */
export const toCreateData = (row: TEmbeddedData) => ({
  id: row.id,
  key: row.key,
  name: row.name,
  description: row.description,
  source: row.source,
  dataType: row.dataType,
  defaultValue: toStoredDefaultValue(row.defaultValue),
  locked: row.locked,
  surveyId: null,
  workspaceId: row.workspaceId,
});

/**
 * Whether a Prisma error is the unique violation on `@@unique([workspaceId, key])`.
 *
 * Keyed on the code rather than on `instanceof PrismaClientKnownRequestError`, matching
 * `createContactAttributeKey`: the class identity is the Prisma runtime's, and this has to hold for
 * an error that crossed a module boundary as well as one thrown in process.
 */
export const isKeyConflict = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === PrismaErrorType.UniqueConstraintViolation;

/** Whether a Prisma error says the row a write names is gone. Keyed on the code, as {@link isKeyConflict}. */
export const isRecordNotFound = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === PrismaErrorType.RecordNotFound;

const LIBRARY_LOCK_PREFIX = "embedded-data-library:";

/**
 * Run a write that adds rows to a workspace's library while holding that library's lock, so the count
 * {@link assertLibraryWithinCap} reads can't miss rows another create or promote is adding.
 */
export const withLibraryLock = <T>(
  workspaceId: string,
  write: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${LIBRARY_LOCK_PREFIX + workspaceId}))`;
    return write(tx);
  });

/**
 * Refuses a write that took the library past its cap; the throw rolls it back. Call it inside
 * {@link withLibraryLock} after the write, so a taken key or a missing field answers as itself rather than
 * as a full library.
 */
export const assertLibraryWithinCap = async (
  tx: Prisma.TransactionClient,
  workspaceId: string
): Promise<void> => {
  const stored = await tx.embeddedData.count({ where: { workspaceId, key: { not: null } } });
  if (stored > EMBEDDED_DATA_LIBRARY_MAX_FIELDS) throw new EmbeddedDataLibraryFullError();
};

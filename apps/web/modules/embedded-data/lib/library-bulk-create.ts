import "server-only";
import { isUniqueConstraintError } from "@formbricks/database/errors";
import type { TEmbeddedData } from "@formbricks/types/embedded-data";
import { getEmbeddedDataRowIssues } from "@formbricks/types/embedded-data";
import { assertNewReleaseWorkEnabled } from "@/lib/upgrade/compatibility";
import {
  EmbeddedDataKeyConflictError,
  type TBulkCreateIssue,
  type TBulkCreateResult,
  type TCreateSharedEmbeddedDataInput,
  type TSharedEmbeddedData,
} from "../types";
import {
  SELECT_SHARED_FIELD,
  asSharedField,
  assertLibraryWithinCap,
  newLibraryRow,
  toCreateData,
  withLibraryLock,
} from "./library-row";

/** What makes two fields under one key the same field: everything a create sets besides the key. */
const DEFINITION_COLUMNS = ["name", "description", "source", "dataType", "defaultValue", "locked"] as const;

const isSameDefinition = (row: TEmbeddedData, stored: TSharedEmbeddedData): boolean =>
  DEFINITION_COLUMNS.every((column) => row[column] === stored[column]);

/** Every row the request itself gets wrong: a definition no create would take, or a key it repeats. */
const findIssues = (
  rows: TEmbeddedData[],
  storedByKey: ReadonlyMap<string | null, TSharedEmbeddedData>
): TBulkCreateIssue[] => {
  const seen = new Set<string | null>();
  return rows.flatMap((row, index) => {
    // A key already in the library keeps its place even if it has since become reserved.
    const storedKey = storedByKey.get(row.key)?.key ?? null;
    const issues: TBulkCreateIssue[] = getEmbeddedDataRowIssues(row, storedKey).map(({ path, message }) => ({
      index,
      field: path.join("."),
      message,
    }));
    if (seen.has(row.key)) {
      issues.push({
        index,
        field: "key",
        message: "An earlier field in this request has this key",
        code: "duplicate_identifier",
      });
    }
    seen.add(row.key);
    return issues;
  });
};

/**
 * Adds several fields to the workspace library in one transaction, and says what became of each.
 *
 * All or nothing for what the request gets wrong: one invalid definition or repeated key writes nothing
 * and every bad row is named, so the caller fixes them in one pass. A key the library already holds is
 * not a mistake: its row answers `unchanged`, or `conflict` when the definitions differ, and the stored
 * field is never overwritten. That makes a retry after a lost answer safe.
 */
export const bulkCreateSharedEmbeddedData = async (
  workspaceId: string,
  inputs: TCreateSharedEmbeddedDataInput[]
): Promise<TBulkCreateResult> => {
  await assertNewReleaseWorkEnabled();
  const rows = inputs.map((input) => newLibraryRow(workspaceId, input));

  try {
    return await withLibraryLock(workspaceId, async (tx) => {
      const stored = await tx.embeddedData.findMany({
        where: { workspaceId, key: { in: inputs.map(({ key }) => key) } },
        select: SELECT_SHARED_FIELD,
      });
      const storedByKey = new Map(stored.map((row) => [row.key, asSharedField(row)]));

      const issues = findIssues(rows, storedByKey);
      if (issues.length > 0) return { ok: false, issues };

      const newRows = rows.filter((row) => !storedByKey.has(row.key));
      const created =
        newRows.length > 0
          ? await tx.embeddedData.createManyAndReturn({
              data: newRows.map(toCreateData),
              select: SELECT_SHARED_FIELD,
            })
          : [];
      if (created.length > 0) await assertLibraryWithinCap(tx, workspaceId);
      const createdByKey = new Map(created.map((row) => [row.key, asSharedField(row)]));

      return {
        ok: true,
        rows: rows.map((row) => {
          const existing = storedByKey.get(row.key);
          if (existing) {
            return { status: isSameDefinition(row, existing) ? "unchanged" : "conflict", field: existing };
          }
          const field = createdByKey.get(row.key);
          if (!field) throw new Error("A created Embedded Data field was not returned");
          return { status: "created", field };
        }),
      };
    });
  } catch (error) {
    // Only a writer that does not take the library's lock can get here: a pod of the previous release
    // during a rolling deploy. Nothing was written, so the caller can send the same request again.
    if (isUniqueConstraintError(error)) throw new EmbeddedDataKeyConflictError();
    throw error;
  }
};

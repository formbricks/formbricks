import { z } from "zod";
import { Prisma } from "@formbricks/database/prisma";
import { ZId } from "@formbricks/types/common";
import { whereAfterCreatedAt } from "@/lib/utils/created-at-keyset";
import { throwIfCancelled } from "@/lib/utils/export-cancelled";

/** The last response of a batch sorted by `createdAt desc, id desc`; the next batch starts after it. */
export const ZResponseCursor = z.object({ id: ZId, createdAt: z.date() });

export type TResponseCursor = z.infer<typeof ZResponseCursor>;

/**
 * Narrows `where` to the responses after `cursor` in the `createdAt desc, id desc` order the batch
 * loops sort by.
 *
 * Built from the cursor's own values on purpose. An `id < cursor` range only holds while ids and
 * `createdAt` agree, which imported responses keeping their original dates break. Prisma's `cursor`
 * option looks the cursor row up again, so a response deleted between batches ends the loop early.
 * The `lte` bound lets the (surveyId, createdAt, id) index start at the cursor, and the condition is
 * ANDed so it never replaces an id or createdAt condition from the filter.
 *
 * Responses that change while a loop is still reading: a deleted one drops out, a new one sorts
 * before the cursor (its `createdAt` is newer) and is not returned, and a backdated one inserted
 * past the cursor comes back in a later batch. No response is returned twice.
 */
export const whereAfterResponseCursor = (
  where: Prisma.ResponseWhereInput,
  cursor?: TResponseCursor
): Prisma.ResponseWhereInput => {
  if (!cursor) return where;

  return { AND: [where, whereAfterCreatedAt("desc", cursor)] };
};

/**
 * The batches of a read in `createdAt desc, id desc` order, one `fetchBatch` call at a time: each starts
 * after the last response of the one before, and the loop ends on a short batch. The caller holds one
 * batch at a time, so a read of any size costs one batch of memory. With a `signal`, an aborted request
 * stops the read before the next query (`ExportCancelledError`).
 */
export async function* responseBatches<T extends { id: string; createdAt: Date }>(
  fetchBatch: (cursor: TResponseCursor | undefined) => Promise<T[]>,
  batchSize: number,
  signal?: AbortSignal
): AsyncGenerator<T[]> {
  let cursor: TResponseCursor | undefined;
  while (true) {
    throwIfCancelled(signal);
    const batch = await fetchBatch(cursor);
    if (batch.length > 0) yield batch;

    const last = batch.at(-1);
    if (!last || batch.length < batchSize) return;
    cursor = { id: last.id, createdAt: last.createdAt };
  }
}

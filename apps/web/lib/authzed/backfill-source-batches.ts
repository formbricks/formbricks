import "server-only";
import { AUTHZED_TARGET_CHUNK_SIZE } from "./constants";

/**
 * Run a reader over one chunk at a time, concatenating the results.
 *
 * Both readers below build a `where: { OR: [...] }` from their input, which is unbounded by
 * construction — so both need the same chunking, and it lives here once rather than being re-derived
 * per reader. Sequential rather than parallel: these run inside a sweep that already bounds its own
 * concurrency, and a fan-out here would multiply it.
 */
export const inChunks = async <TItem>(
  items: ReadonlyArray<TItem>,
  read: (chunk: ReadonlyArray<TItem>) => Promise<ReadonlyArray<TItem>>
): Promise<ReadonlyArray<TItem>> => {
  const collected: TItem[] = [];
  for (let start = 0; start < items.length; start += AUTHZED_TARGET_CHUNK_SIZE) {
    collected.push(...(await read(items.slice(start, start + AUTHZED_TARGET_CHUNK_SIZE))));
  }

  return collected;
};

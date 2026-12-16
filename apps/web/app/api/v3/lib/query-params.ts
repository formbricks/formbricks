/**
 * Reads a single-valued query parameter, trimmed. A missing, empty or whitespace-only value reads as
 * `undefined`, so the list schemas treat `?cursor=` the same as no `cursor` at all.
 */
export const readTrimmedQueryParam = (searchParams: URLSearchParams, key: string): string | undefined =>
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty or whitespace-only value reads as absent
  searchParams.get(key)?.trim() || undefined;

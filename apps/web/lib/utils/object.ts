/** Narrow only the container. Each element still needs its own check. */
export const isUnknownArray: (value: unknown) => value is unknown[] = Array.isArray;

/** A JSON object: not `null`, not an array, not a primitive. Each value still needs its own check. */
export const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const capitalize = (value: string): string => {
  if (!value) return "";

  return `${value.charAt(0).toUpperCase()}${value.slice(1).toLowerCase()}`;
};

/** Only the entries of `record` whose key is in `keys`. */
export const pickKeys = <TValue>(
  record: Record<string, TValue>,
  keys: ReadonlySet<string>
): Record<string, TValue> => Object.fromEntries(Object.entries(record).filter(([key]) => keys.has(key)));

/** The entries of `record` whose key is not in `keys`. */
export const omitKeys = <TValue>(
  record: Record<string, TValue>,
  keys: ReadonlySet<string>
): Record<string, TValue> => Object.fromEntries(Object.entries(record).filter(([key]) => !keys.has(key)));

/** The keys a comparison counts: all of them, or, ignoring `undefined`, only those that hold a value. */
const comparedKeys = (record: Record<string, unknown>, ignoreUndefined: boolean): string[] =>
  ignoreUndefined ? Object.keys(record).filter((key) => record[key] !== undefined) : Object.keys(record);

const deepEqual = (left: unknown, right: unknown, ignoreUndefined: boolean): boolean => {
  if (Object.is(left, right)) return true;

  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }

  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;

    return left.every((item, index) => deepEqual(item, right[index], ignoreUndefined));
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = comparedKeys(leftRecord, ignoreUndefined);
  const rightKeys = comparedKeys(rightRecord, ignoreUndefined);

  if (leftKeys.length !== rightKeys.length) return false;

  return leftKeys.every(
    (key) => Object.hasOwn(rightRecord, key) && deepEqual(leftRecord[key], rightRecord[key], ignoreUndefined)
  );
};

export const isDeepEqual = (left: unknown, right: unknown): boolean => deepEqual(left, right, false);

/**
 * `isDeepEqual`, reading a key that holds `undefined` as the same as a missing key. For comparing a value
 * that came back over JSON, which drops such keys, with one that never left the page, which keeps them.
 */
export const isDeepEqualIgnoringUndefined = (left: unknown, right: unknown): boolean =>
  deepEqual(left, right, true);

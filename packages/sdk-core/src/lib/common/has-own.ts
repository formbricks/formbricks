/**
 * Whether `key` is `value`'s own property, not one it inherits (`constructor`, `toString`). Use it for
 * every own-key lookup in SDK Core instead of `Object.hasOwn`, which is ES2022 and missing on the oldest
 * engines the mobile build runs on, and instead of `key in value`, which also sees inherited keys.
 */
export const hasOwn = (value: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

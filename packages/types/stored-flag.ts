/** JSON and IndexedDB can hold a string such as "false". Only a stored boolean true enables a flag. */
export const isStoredFlagEnabled = (value: unknown): boolean => value === true;

/** Opt-out flags stay on unless the stored value is explicitly false. */
export const isStoredFlagDisabled = (value: unknown): boolean => value === false;

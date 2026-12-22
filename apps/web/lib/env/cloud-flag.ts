/**
 * Decodes `IS_FORMBRICKS_CLOUD`. Config validation (`runtime-values.ts`) and runtime enforcement
 * (`constants.ts`) both read the flag through this, so they cannot disagree on what counts as Cloud.
 */
export const isFormbricksCloudFlag = (value: string | undefined): boolean => value === "1";

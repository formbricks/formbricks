/**
 * The storage error codes an upload can fail with.
 *
 * Split from `./storage`, which re-exports everything here, so the survey renderer can
 * import them without bundling zod (ENG-7995). Keep it zod-free.
 */

export const STORAGE_ERROR_CODES = {
  S3_CREDENTIALS_ERROR: "s3_credentials_error",
  S3_CLIENT_ERROR: "s3_client_error",
} as const;

export const STORAGE_CONFIGURATION_ERROR_CODES = new Set<string>([
  STORAGE_ERROR_CODES.S3_CREDENTIALS_ERROR,
  STORAGE_ERROR_CODES.S3_CLIENT_ERROR,
]);

export type TStorageConfigurationErrorCode = (typeof STORAGE_ERROR_CODES)[keyof typeof STORAGE_ERROR_CODES];

export interface TStorageApiErrorDetails {
  fileName?: string;
  storage_error_code?: string;
}

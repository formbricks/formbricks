import "server-only";
import { isAPIError } from "better-auth/api";
import { TWO_FACTOR_ERROR_CODES } from "better-auth/plugins";

export { TWO_FACTOR_ERROR_CODES };

/** Better Auth's codes for an account locked after failed codes, or a sign-in challenge out of attempts. */
export const LOCKED_ERROR_CODES: ReadonlySet<string> = new Set([
  TWO_FACTOR_ERROR_CODES.ACCOUNT_TEMPORARILY_LOCKED.code,
  TWO_FACTOR_ERROR_CODES.TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE.code,
]);

/** Better Auth's codes for a wrong code. A code the verify hook refused (reused) ends up here too. */
export const WRONG_CODE_ERROR_CODES: ReadonlySet<string> = new Set([
  TWO_FACTOR_ERROR_CODES.INVALID_CODE.code,
  TWO_FACTOR_ERROR_CODES.INVALID_BACKUP_CODE.code,
]);

/** Better Auth's error code for an `APIError`, or `null` for anything else. */
export const betterAuthErrorCode = (error: unknown): string | null => {
  if (!isAPIError(error)) return null;
  const code = (error.body as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : null;
};

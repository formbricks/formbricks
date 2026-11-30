import type {
  TTwoFactorConfirmationBody,
  TTwoFactorEnrollmentBody,
  TTwoFactorRemovalBody,
} from "@/app/api/internal/users/me/two-factor/schemas";
import { sendApiRequest } from "@/modules/api/lib/internal-api-client";

const BASE_PATH = "/api/internal/users/me/two-factor";

/** A started setup: what the authenticator app needs. `secret` is for typing in by hand, readable only now. */
export type TTwoFactorEnrollment = {
  totpUri: string;
  qrCodeDataUrl: string;
  secret: string;
};

/** A confirmed setup's backup codes, as stored. No route returns them again. */
export type TTwoFactorConfirmation = {
  backupCodes: string[];
};

/** Start a setup with the account password. A pending setup is replaced. */
export const startTwoFactorEnrollment = (body: TTwoFactorEnrollmentBody) =>
  sendApiRequest<TTwoFactorEnrollment>(`${BASE_PATH}/enrollment`, { method: "POST", body });

/**
 * Turn 2FA on by confirming the pending setup with an authenticator code. No client timeout: the route
 * emails the user before it answers, and a slow mail server must not make the client give up on an answer
 * that carries the only copy of the backup codes after 2FA is already on.
 */
export const confirmTwoFactorEnrollment = (body: TTwoFactorConfirmationBody) =>
  sendApiRequest<TTwoFactorConfirmation>(`${BASE_PATH}/enrollment/confirmation`, {
    method: "POST",
    body,
    timeoutMs: null,
  });

/**
 * Turn 2FA off with the password plus an authenticator code or an unused backup code. Answers 204. No
 * client timeout, for the same reason: giving up early would report a failure for a change that happened.
 */
export const removeTwoFactor = (body: TTwoFactorRemovalBody) =>
  sendApiRequest<void>(`${BASE_PATH}/removal`, { method: "POST", body, timeoutMs: null });

import type {
  TTwoFactorConfirmationBody,
  TTwoFactorEnrollmentBody,
  TTwoFactorRemovalBody,
} from "@/app/api/internal/users/me/two-factor/schemas";
import type {
  TTwoFactorConfirmation,
  TTwoFactorEnrollment,
} from "@/app/api/internal/users/me/two-factor/serializers";
import { sendApiRequest } from "@/modules/api/lib/internal-api-client";

const BASE_PATH = "/api/internal/users/me/two-factor";

/** Sees each response before its body is read, failed or not: when the server answered. */
type TResponseObserver = { onResponse?: (response: Response) => void };

/** Start a setup with the account password. A pending setup is replaced. */
export const startTwoFactorEnrollment = (
  body: TTwoFactorEnrollmentBody,
  { onResponse }: TResponseObserver = {}
) => sendApiRequest<TTwoFactorEnrollment>(`${BASE_PATH}/enrollment`, { method: "POST", body, onResponse });

/**
 * Turn 2FA on by confirming the pending setup with an authenticator code. No client timeout: the route signs
 * the user's other sessions out before it answers, and a slow answer must not make the client give up on
 * the only copy of the backup codes after 2FA is already on.
 */
export const confirmTwoFactorEnrollment = (
  body: TTwoFactorConfirmationBody,
  { onResponse }: TResponseObserver = {}
) =>
  sendApiRequest<TTwoFactorConfirmation>(`${BASE_PATH}/enrollment/confirmation`, {
    method: "POST",
    body,
    timeoutMs: null,
    onResponse,
  });

/**
 * Turn 2FA off with the password plus an authenticator code or an unused backup code. Answers 204. No
 * client timeout, for the same reason: giving up early would report a failure for a change that happened.
 */
export const removeTwoFactor = (body: TTwoFactorRemovalBody, { onResponse }: TResponseObserver = {}) =>
  sendApiRequest<void>(`${BASE_PATH}/removal`, { method: "POST", body, timeoutMs: null, onResponse });

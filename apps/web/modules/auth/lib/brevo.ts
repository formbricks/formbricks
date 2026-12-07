import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { TUserEmail, ZUserEmail } from "@formbricks/types/user";
import { BREVO_API_KEY, BREVO_LIST_ID } from "@/lib/constants";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";

/**
 * How long one Brevo contact request (headers and body) may take. Contact sync is best-effort, but the
 * profile, email-change and account-deletion requests await it, so a stalled Brevo must not hold them:
 * past this deadline the request is abandoned and logged like any other Brevo failure.
 */
export const BREVO_REQUEST_TIMEOUT_MS = 5_000;

type BrevoCreateContact = {
  email?: string;
  ext_id?: string;
  attributes?: Record<string, string | string[]>;
  emailBlacklisted?: boolean;
  smsBlacklisted?: boolean;
  listIds?: number[];
  updateEnabled?: boolean;
  smtpBlacklistSender?: string[];
};

type BrevoUpdateContact = {
  attributes?: Record<string, string>;
  emailBlacklisted?: boolean;
  smsBlacklisted?: boolean;
  listIds?: number[];
  unlinkListIds?: number[];
  smtpBlacklistSender?: string[];
};

export const createBrevoCustomer = async ({ id, email }: { id: string; email: TUserEmail }) => {
  if (!BREVO_API_KEY) {
    return;
  }

  validateInputs([id, ZId], [email, ZUserEmail]);

  try {
    const requestBody: BrevoCreateContact = {
      email,
      ext_id: id,
      updateEnabled: false,
    };

    // Add `listIds` only if `BREVO_LIST_ID` is defined
    const listId = BREVO_LIST_ID ? parseInt(BREVO_LIST_ID, 10) : null;
    if (listId && !Number.isNaN(listId)) {
      requestBody.listIds = [listId];
    }

    const res = await fetch("https://api.brevo.com/v3/contacts", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "api-key": BREVO_API_KEY,
      },
      signal: AbortSignal.timeout(BREVO_REQUEST_TIMEOUT_MS),
      body: JSON.stringify(requestBody),
    });

    if (res.status !== 201) {
      const errorText = await res.text();
      logger.error({ errorText }, "Error sending user to Brevo");
    }
  } catch (error) {
    logger.error(loggableError(error), "Error sending user to Brevo");
  }
};

export const updateBrevoCustomer = async ({ id, email }: { id: string; email: TUserEmail }) => {
  if (!BREVO_API_KEY) {
    return;
  }

  validateInputs([id, ZId], [email, ZUserEmail]);

  try {
    const requestBody: BrevoUpdateContact = {
      attributes: {
        EMAIL: email,
      },
    };

    const res = await fetch(`https://api.brevo.com/v3/contacts/${id}?identifierType=ext_id`, {
      method: "PUT",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "api-key": BREVO_API_KEY,
      },
      signal: AbortSignal.timeout(BREVO_REQUEST_TIMEOUT_MS),
      body: JSON.stringify(requestBody),
    });

    if (res.status !== 204) {
      const errorText = await res.text();
      logger.error({ errorText }, "Error updating user in Brevo");
    }
  } catch (error) {
    logger.error(loggableError(error), "Error updating user in Brevo");
  }
};

export const deleteBrevoCustomerByEmail = async ({ email }: { email: TUserEmail }) => {
  if (!BREVO_API_KEY) {
    return;
  }

  const encodedEmail = encodeURIComponent(email.toLowerCase());

  try {
    const res = await fetch(`https://api.brevo.com/v3/contacts/${encodedEmail}?identifierType=email_id`, {
      method: "DELETE",
      headers: {
        Accept: "application/json",
        "api-key": BREVO_API_KEY,
      },
      signal: AbortSignal.timeout(BREVO_REQUEST_TIMEOUT_MS),
    });

    if (res.status !== 204) {
      const errorText = await res.text();
      logger.error({ errorText }, "Error deleting user from Brevo");
    }
  } catch (error) {
    // Name and frames only: the request URL can carry the email, and a fetch error can repeat it.
    logger.error(loggableError(error), "Error deleting user from Brevo");
  }
};

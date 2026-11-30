import "server-only";
import { logger } from "@formbricks/logger";
import { SAML_PRODUCT, SAML_TENANT } from "@/lib/constants";
import { loggableError } from "@/lib/utils/loggable-error";
import jackson from "@/modules/ee/auth/saml/lib/jackson";
import type { TSsoAvailability } from "./sso-availability";

/** Whether Jackson holds exactly the one SAML connection the SAML button signs in with. Throws on failure. */
const hasSingleSamlConnection = async (): Promise<boolean> => {
  const jacksonInstance = await jackson();
  if (!jacksonInstance) return false;

  const connections = await jacksonInstance.connectionController.getConnections({
    product: SAML_PRODUCT,
    tenant: SAML_TENANT,
  });
  return connections.length === 1;
};

/**
 * Whether this instance has exactly one SAML connection, the one the SAML button signs in with. Asked
 * where the login and sign-up pages render, and only when the button is offered, so a page without SAML
 * never starts Jackson. The button refuses to start sign-in without it.
 *
 * A failed lookup answers false, as the click-time action it replaces did: the button then shows its
 * connection error instead of the page failing to render.
 */
export const getSamlConnectionExists = async ({ providers }: TSsoAvailability): Promise<boolean> => {
  if (!providers.saml) return false;

  try {
    return await hasSingleSamlConnection();
  } catch (error) {
    logger.error(loggableError(error), "SAML connection lookup failed");
    return false;
  }
};

/**
 * Whether a SAML-linked user can sign in with SAML here, once SAML is licensed and enabled: the button
 * needs the one connection, so without it SAML does not count as offered and the password comes back
 * (ENG-2590). A failed lookup answers true, the opposite of the page's answer above: an outage must not
 * let a password past the IdP.
 */
export const isSamlSignInUsable = async (): Promise<boolean> => {
  try {
    return await hasSingleSamlConnection();
  } catch (error) {
    logger.error(loggableError(error), "SAML connection lookup failed during the SSO sign-in check");
    return true;
  }
};

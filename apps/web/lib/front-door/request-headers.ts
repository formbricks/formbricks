import { TRUSTED_PROXY_HOP_COUNT } from "@/lib/constants";
import { FORMBRICKS_CLIENT_IP_HEADER, resolveClientIp } from "@/lib/utils/client-ip";

export const REQUEST_ID_HEADER = "x-request-id";
export const REQUEST_START_TIME_HEADER = "x-start-time";

/**
 * What the front of the application writes on every request before any handler runs. Proxy does it in
 * a single-process container and the API server does it for the requests it answers itself, with this
 * one function, so a handler reads the same headers either way.
 *
 * A caller may send the client-address header directly. It is overwritten with the address resolved
 * here, or removed when none resolves: downstream code must never see an identity the front did not
 * establish itself.
 */
export const stampTrustedRequestHeaders = (headers: Headers): void => {
  const clientIp = resolveClientIp(headers, TRUSTED_PROXY_HOP_COUNT);
  if (clientIp) headers.set(FORMBRICKS_CLIENT_IP_HEADER, clientIp);
  else headers.delete(FORMBRICKS_CLIENT_IP_HEADER);

  headers.set(REQUEST_ID_HEADER, crypto.randomUUID());
  headers.set(REQUEST_START_TIME_HEADER, Date.now().toString());
};

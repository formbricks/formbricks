import "server-only";
import { logger } from "@formbricks/logger";
import { AUDIT_LOG_GET_USER_IP } from "@/lib/constants";
import { getRequestHeaders } from "@/lib/request-scope";
import { UNTRUSTED_CLIENT_IP, getClientIpFromHeaders } from "@/lib/utils/client-ip";
import { loggableError } from "@/lib/utils/loggable-error";
import { UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";
import type { TAuditRequestMetadata } from "@/modules/ee/audit-logs/types/request-metadata";

export const UNKNOWN_AUDIT_REQUEST_METADATA: TAuditRequestMetadata = {
  ipAddress: UNKNOWN_DATA,
  userAgent: UNKNOWN_DATA,
};

// Strip controls so an arbitrary header cannot inject terminal or log control sequences.
// eslint-disable-next-line no-control-regex
const USER_AGENT_CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

/** User agents are client-reported hints, never authenticated browser or automation identities. */
export const sanitizeAuditUserAgent = (value: string | null): string =>
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- a user agent that is empty once sanitized is unknown too
  value?.replace(USER_AGENT_CONTROL_CHARACTERS, "").trim().slice(0, 1024) || UNKNOWN_DATA;

/** Snapshot only the trusted Proxy identity and User-Agent; never retain the full request headers. */
export const getAuditRequestMetadata = async (requestHeaders?: Headers): Promise<TAuditRequestMetadata> => {
  let headersList: Headers;
  try {
    headersList = requestHeaders ?? (await getRequestHeaders());
  } catch (err) {
    logger.warn({ err: loggableError(err) }, "Failed to read request metadata for audit logging");
    // No request, so no client: the event is still recorded, with no address made up for it.
    return { ipAddress: UNKNOWN_DATA, userAgent: UNKNOWN_DATA };
  }

  let ipAddress = UNKNOWN_DATA;
  if (AUDIT_LOG_GET_USER_IP) {
    try {
      ipAddress = await getClientIpFromHeaders(headersList);
    } catch (err) {
      logger.warn({ err: loggableError(err) }, "Failed to resolve client IP for audit logging");
      ipAddress = UNTRUSTED_CLIENT_IP;
    }
  }

  return { ipAddress, userAgent: sanitizeAuditUserAgent(headersList.get("user-agent")) };
};

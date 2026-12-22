import type { Event } from "@sentry/nextjs";
import { SETUP_PROOF_COOKIE_BASE_NAME } from "@/lib/instance/setup-proof-cookie";

const REDACTED = "[redacted]";
const COOKIE_NAME_PATTERN = SETUP_PROOF_COOKIE_BASE_NAME.replaceAll(".", String.raw`\.`);
const PROOF_IN_COOKIE_HEADER = new RegExp(`(${COOKIE_NAME_PATTERN}=)[^;]*`, "g");

/**
 * `beforeSend` step that removes the setup proof (ENG-7531) from a Sentry event. For ten minutes it lets
 * whoever holds it create the first administrator, and an uncaught error reports the request's cookies.
 */
export const scrubSetupProof = <TEvent extends Event>(event: TEvent): TEvent => {
  const { request } = event;
  if (!request) return event;

  const headers =
    request.headers &&
    Object.fromEntries(
      Object.entries(request.headers).map(([name, value]) => [
        name,
        name.toLowerCase() === "cookie" ? value.replace(PROOF_IN_COOKIE_HEADER, `$1${REDACTED}`) : value,
      ])
    );
  const cookies =
    request.cookies &&
    Object.fromEntries(
      Object.entries(request.cookies).map(([name, value]) => [
        name,
        name.endsWith(SETUP_PROOF_COOKIE_BASE_NAME) ? REDACTED : value,
      ])
    );
  return { ...event, request: { ...request, ...(headers && { headers }), ...(cookies && { cookies }) } };
};

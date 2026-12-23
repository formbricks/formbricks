import type { Event } from "@sentry/nextjs";
import { SETUP_PROOF_COOKIE_BASE_NAME } from "@/lib/instance/setup-proof-cookie";

const REDACTED = "[redacted]";
const COOKIE_NAME_PATTERN = SETUP_PROOF_COOKIE_BASE_NAME.replaceAll(".", String.raw`\.`);
const PROOF_IN_COOKIE_HEADER = new RegExp(`(${COOKIE_NAME_PATTERN}=)[^;]*`, "g");

/**
 * `beforeSend` and `beforeSendTransaction` step that removes the setup proof and the setup token (ENG-7531) from a Sentry event. Either
 * lets whoever holds it create the first administrator. An uncaught error reports the request's cookies, and
 * with other SDK options its body, where the token is: the body is dropped whole.
 *
 * Covers `event.request` only. Sentry tracing is off; turning it on also means scrubbing the cookies the SDK
 * copies into span attributes (`http.request.header.cookie.*`).
 */
export const scrubSetupProof = <TEvent extends Event>(event: TEvent): TEvent => {
  if (!event.request) return event;
  const { data: _body, ...request } = event.request;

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

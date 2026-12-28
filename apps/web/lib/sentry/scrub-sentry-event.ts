import type { Event } from "@sentry/nextjs";
import { REDACTED_URL_CREDENTIAL, redactUrlCredentials } from "@/lib/utils/redact-url-credentials";
import { redactWebhookTokens } from "@/lib/utils/redact-webhook-token";

/** Containers deeper than this are redacted whole; Sentry events are shallow in practice. */
const MAX_SCRUB_DEPTH = 32;

/**
 * The request headers an event keeps. `sendDefaultPii: false` holds back only client IP headers, so the SDK
 * reports session cookies, bearer tokens and API keys. A list of what to keep, not of what to drop, so a new
 * credential header is out until someone adds it. `next-router-state-tree` is out as well: it repeats the
 * page's route parameters, split into segments the URL patterns do not match.
 */
const REPORTED_HEADERS = new Set([
  "accept",
  "accept-language",
  "content-length",
  "content-type",
  "host",
  "next-router-prefetch",
  "next-url",
  "origin",
  "referer",
  "rsc",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "user-agent",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-request-id",
]);

const redact = (value: string): string => redactUrlCredentials(redactWebhookTokens(value));

const scrubValue = (value: unknown, depth: number): unknown => {
  if (typeof value === "string") return redact(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_SCRUB_DEPTH) return REDACTED_URL_CREDENTIAL;
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));

  const scrubbed: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    scrubbed[key] = scrubValue(entry, depth + 1);
  }
  return scrubbed;
};

/** Replaces URL credentials in every string of `value`. */
export const scrubStrings = <TValue extends object>(value: TValue): TValue => scrubValue(value, 0) as TValue;

/** Built from the fields to keep, so cookies, the body and whatever the SDK adds next stay out. */
const scrubRequest = ({
  url,
  method,
  query_string: queryString,
  headers,
}: NonNullable<Event["request"]>) => ({
  ...(url && { url }),
  ...(method && { method }),
  // Without its leading `?` the first parameter would not read as one.
  ...(typeof queryString === "string" && { query_string: redact(`?${queryString}`).slice(1) }),
  ...(headers && {
    headers: Object.fromEntries(
      Object.entries(headers).filter(([name]) => REPORTED_HEADERS.has(name.toLowerCase()))
    ),
  }),
});

/**
 * Removes credentials from a Sentry event. In every string: Webhook Secret URL tokens (ADR 0057), the
 * tokens of contact survey, invite, password reset and email change links, and every query value. Every
 * string is checked rather than a list of known fields, because the SDK and Next.js add the page or
 * request URL to more places than one would list: request, referrer, breadcrumbs, stack frames, contexts.
 * From the request: its cookies, its body and every header not in `REPORTED_HEADERS`.
 */
export const scrubSentryEvent = <TEvent extends Event>(event: TEvent): TEvent => {
  // The SDK's own bookkeeping: it is dropped before sending, and holds live scope objects.
  const { sdkProcessingMetadata, ...sent } = event;
  const request = sent.request && scrubRequest(sent.request);
  return {
    ...scrubStrings({ ...sent, ...(request && { request }) }),
    ...(sdkProcessingMetadata && { sdkProcessingMetadata }),
  } as TEvent;
};

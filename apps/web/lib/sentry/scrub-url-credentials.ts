import type { Event } from "@sentry/nextjs";
import { redactUrlCredentials } from "@/lib/utils/redact-url-credentials";
import { redactWebhookTokens } from "@/lib/utils/redact-webhook-token";

/** Containers deeper than this are left as they are; Sentry events are shallow in practice. */
const MAX_SCRUB_DEPTH = 32;

/** Next.js sends the page's route parameters and query in this header, URL-encoded and split into segments. */
const ROUTER_STATE_HEADER = "next-router-state-tree";

const redact = (value: string): string => redactUrlCredentials(redactWebhookTokens(value));

const scrubValue = (value: unknown, depth: number): unknown => {
  if (typeof value === "string") return redact(value);
  if (depth >= MAX_SCRUB_DEPTH || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));

  const scrubbed: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    scrubbed[key] = scrubValue(entry, depth + 1);
  }
  return scrubbed;
};

/** Replaces URL credentials in every string of `value`. */
export const scrubStrings = <TValue extends object>(value: TValue): TValue => scrubValue(value, 0) as TValue;

const scrubRequest = (request: NonNullable<Event["request"]>): Event["request"] => {
  const { query_string: queryString, headers, ...rest } = request;
  return {
    ...rest,
    ...(headers && {
      headers: Object.fromEntries(
        Object.entries(headers).filter(([name]) => name.toLowerCase() !== ROUTER_STATE_HEADER)
      ),
    }),
    // Without its leading `?` the first parameter would not read as one.
    ...(typeof queryString === "string" && { query_string: redact(`?${queryString}`).slice(1) }),
  };
};

/**
 * Removes the credentials our links carry from a Sentry event: Webhook Secret URL tokens (ADR 0057), the
 * tokens of contact survey, invite, password reset and email change links, and every query value. Every
 * string is checked rather than a list of known fields, because the SDK and Next.js add the page or
 * request URL to more places than one would list: request, referrer, breadcrumbs, stack frames, contexts.
 */
export const scrubUrlCredentials = <TEvent extends Event>(event: TEvent): TEvent => {
  // The SDK's own bookkeeping: it is dropped before sending, and holds live scope objects.
  const { sdkProcessingMetadata, ...sent } = event;
  const request = sent.request && scrubRequest(sent.request);
  return {
    ...scrubStrings({ ...sent, ...(request && { request }) }),
    ...(sdkProcessingMetadata && { sdkProcessingMetadata }),
  } as TEvent;
};

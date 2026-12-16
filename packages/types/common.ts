import { z } from "zod";
import { isWebUrl } from "./web-url";

export const ZBoolean = z.boolean();

export const ZString = z.string();

export const ZUrl = z.url();

/**
 * Schema for storage URLs that can be either:
 * - Full URLs (http:// or https://)
 * - Relative storage paths (/storage/...)
 */
export const ZStorageUrl = z.string().refine(
  (val) => {
    // Allow relative storage paths
    if (val.startsWith("/storage/")) {
      return true;
    }
    // Otherwise validate as URL
    try {
      const parsed = new URL(val);
      // The scheme has to be constrained, not just parseable: these values are survey image/video
      // URLs, organization logos and favicons, and styling background URLs, and they are rendered
      // straight into `src`/`href` attributes. `new URL()` happily accepts `javascript:`, `data:` and
      // `vbscript:`, so accepting any parseable URL turned an editable survey field into stored XSS —
      // on a link survey that executes on the Formbricks origin, and in an embedded survey on the
      // customer's own site.
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  },
  {
    error: "Must be a valid http(s) URL or a relative storage path (/storage/...)",
  }
);

export const ZNumber = z.number();

export const ZOptionalNumber = z.number().optional();

export const ZOptionalString = z.string().optional();

export const ZNullableString = z.string().nullable();

export const ZColor = z.string().regex(/^#(?:[A-Fa-f0-9]{3}|[A-Fa-f0-9]{4}|[A-Fa-f0-9]{6}|[A-Fa-f0-9]{8})$/);

export const ZPlacement = z.enum(["bottomLeft", "bottomRight", "topLeft", "topRight", "center"]);

export type TPlacement = z.infer<typeof ZPlacement>;

export const ZOverlay = z.enum(["none", "light", "dark"]);

export type TOverlay = z.infer<typeof ZOverlay>;

export const ZId = z.cuid2();

/**
 * What `z.cuid2()` actually checks (Zod 4: `/^[0-9a-z]+$/`), said plainly. "cuid2" made agents invent
 * fake cuid2s or send readable ids like `blk_a1`, which fail on the underscore (ENG-7264).
 */
export const SURVEY_STRUCTURE_ID_RULE = "lowercase letters a–z and digits 0–9 only, no capitals, `_` or `-`";

/**
 * The id of a survey's blocks, endings, variables, logic rules, conditions and actions: `ZId`, with an
 * error that states the rule instead of "Invalid cuid2".
 */
export const ZSurveyStructureId = z.cuid2({ error: `Invalid id: use ${SURVEY_STRUCTURE_ID_RULE}` });

export const ZUuid = z.uuid();

export const getZSafeUrl = z.string().superRefine((url, ctx) => {
  safeUrlRefinement(url, ctx);
});

// URL validation for ending cards (button link, redirect URL). Stricter than a protocol check so a
// typo like "http://google" is caught, but a host that is a recall value (a hidden field holding the
// whole URL) is left alone: it can only be known once the survey runs.
export const ZEndingCardUrl = z.string().superRefine((url, ctx) => {
  endingCardUrlRefinement(url, ctx);
});

const RECALL_TOKEN_START = /#recall:[A-Za-z0-9_-]+\/fallback:/y;

// Replaces each complete `#recall:<id>/fallback:<value>#` token with its fallback, the way the survey
// does at runtime when the value is missing. A token without its closing "#" is left as it is, as the
// survey leaves it. An index scan rather than a global regex, which is O(N^2) on a run of open tokens.
const resolveRecallFallbacks = (url: string): string => {
  let resolved = "";
  let copiedUpTo = 0;
  let tokenStart = url.indexOf("#recall:");

  while (tokenStart !== -1) {
    RECALL_TOKEN_START.lastIndex = tokenStart;
    if (RECALL_TOKEN_START.test(url)) {
      const fallbackStart = RECALL_TOKEN_START.lastIndex;
      const fallbackEnd = url.indexOf("#", fallbackStart);
      if (fallbackEnd === -1) break;
      const fallback = url.slice(fallbackStart, fallbackEnd).replaceAll("nbsp", " ").trim();
      resolved += url.slice(copiedUpTo, tokenStart) + fallback;
      copiedUpTo = fallbackEnd + 1;
    }
    tokenStart = url.indexOf("#recall:", Math.max(copiedUpTo, tokenStart + 1));
  }

  return resolved + url.slice(copiedUpTo);
};

const INVALID_WEB_URL = "URL must be a valid web address, like https://example.com";

/**
 * The issue with a web URL, or null when it is a valid `http://` / `https://` address. With
 * `allowDynamicRecallHost` (ending cards), a host made entirely of recall values with no fallback is
 * unknown until the survey runs and is left alone; a fallback is where a respondent without the value
 * lands, so that is the host checked.
 */
const getWebUrlIssue = (
  url: string,
  { allowDynamicRecallHost = false }: { allowDynamicRecallHost?: boolean } = {}
): string | null => {
  const trimmedUrl = url.trim();
  const protocol = ["https://", "http://"].find((prefix) => trimmedUrl.toLowerCase().startsWith(prefix));
  if (!protocol) return "URL must start with http:// or https://";

  // Normalize a standard case-insensitive scheme so the shared validator sees the canonical form;
  // the stored value is left as the author wrote it.
  const normalizedUrl = `${protocol}${trimmedUrl.slice(protocol.length)}`;

  if (allowDynamicRecallHost) {
    const resolvedUrl = resolveRecallFallbacks(normalizedUrl);
    const hostIsFullyDynamic =
      normalizedUrl.startsWith(`${protocol}#recall:`) &&
      /^(?:[/?#]|$)/.test(resolvedUrl.slice(protocol.length));
    if (resolvedUrl !== normalizedUrl && hostIsFullyDynamic) return null;

    // A recall fallback is plain text and may carry spaces (`nbsp` in the token) in the path, query or
    // fragment. Encode them before the whole-URL validator, which rejects raw whitespace; a space in
    // the host becomes `%20` there and still fails the hostname check.
    const encodedUrl = resolvedUrl.replaceAll(" ", "%20");
    return isWebUrl(encodedUrl) ? null : INVALID_WEB_URL;
  }

  // CTA links require a literal host; `getSafeLinkUrlIssue` rejects recall tokens before reaching here.
  return isWebUrl(normalizedUrl) ? null : INVALID_WEB_URL;
};

export const endingCardUrlRefinement = (url: string, ctx: z.RefinementCtx): void => {
  const message = getWebUrlIssue(url, { allowDynamicRecallHost: true });
  if (message) {
    ctx.addIssue({ code: "custom", message });
  }
};

// Ending card button links may also open the respondent's mail client. Redirect-to-URL endings keep
// using `ZEndingCardUrl`: a redirect replaces the survey page, which only makes sense for a web page.
export const ZEndingCardButtonLink = z.string().superRefine((url, ctx) => {
  endingCardButtonLinkRefinement(url, ctx);
});

export const endingCardButtonLinkRefinement = (url: string, ctx: z.RefinementCtx): void => {
  const trimmedUrl = url.trim();
  const scheme = URL_SCHEME.exec(trimmedUrl)?.[1]?.toLowerCase();

  if (scheme === "http" || scheme === "https") {
    endingCardUrlRefinement(url, ctx);
    return;
  }

  if (scheme !== "mailto") {
    ctx.addIssue({
      code: "custom",
      message: "URL must start with http://, https:// or mailto:",
    });
    return;
  }

  const message = getMailtoIssue(trimmedUrl);
  if (message) {
    ctx.addIssue({ code: "custom", message });
  }
};

/**
 * Whether `address` has the shape the survey email validator accepts: one `@` with a non-empty local
 * part, and a dotted domain whose top-level domain has 2+ characters. No whitespace.
 */
export const isEmailAddressShape = (address: string): boolean => {
  const atIndex = address.indexOf("@");
  if (atIndex <= 0 || address.lastIndexOf("@") !== atIndex || /\s/.test(address)) return false;
  const domain = address.slice(atIndex + 1);
  const dotIndex = domain.lastIndexOf(".");
  return dotIndex > 0 && dotIndex < domain.length - 2;
};

const RECALL_PREFIX = "#recall:";
const RECALL_FALLBACK_MARKER = "/fallback:";
const RECALL_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

// A recipient filled in from a recall value is only known at response time. It must use the grammar the
// survey renderer resolves (`#recall:<id>/fallback:<text>#`), and its fallback, which is what the link
// uses when there is no answer, must itself be a valid address.
const isRecallRecipient = (recipient: string): boolean => {
  if (!recipient.startsWith(RECALL_PREFIX) || !recipient.endsWith("#")) return false;
  const body = recipient.slice(RECALL_PREFIX.length, -1);
  const markerIndex = body.indexOf(RECALL_FALLBACK_MARKER);
  if (markerIndex < 0) return false;
  const id = body.slice(0, markerIndex);
  // The runtime expands `nbsp` to a space before using the fallback, so validate that same text: a
  // spacer can never be part of a deliverable email address.
  const fallback = body.slice(markerIndex + RECALL_FALLBACK_MARKER.length).replaceAll("nbsp", " ");
  return RECALL_ID_PATTERN.test(id) && !fallback.includes("#") && isEmailAddressShape(fallback);
};

const isMailtoRecipientValid = (rawRecipient: string, decodedRecipient: string): boolean => {
  // A recall placeholder is only a placeholder when written literally, matching the runtime's
  // `#recall:` regex; a percent-encoded token would be sent as a literal address instead.
  if (rawRecipient.startsWith(RECALL_PREFIX)) return isRecallRecipient(rawRecipient);
  return !decodedRecipient.startsWith(RECALL_PREFIX) && isEmailAddressShape(decodedRecipient);
};

const areMailtoRecipientsValid = (recipients: string): boolean => {
  if (recipients.length === 0) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(recipients);
  } catch {
    return false;
  }
  const rawRecipients = recipients.split(",");
  const decodedRecipients = decoded.split(",");
  if (rawRecipients.length !== decodedRecipients.length) return false;
  return decodedRecipients.every((recipient, index) =>
    isMailtoRecipientValid(rawRecipients[index], recipient)
  );
};

const getMailtoIssue = (url: string): string | null => {
  const recipients = url.slice("mailto:".length).split("?")[0];
  return areMailtoRecipientsValid(recipients) ? null : "mailto: link must include a valid email address";
};

// RFC 3966 subscriber: digits with visual separators, without whitespace.
const TEL_SUBSCRIBER = /^\+?\d(?:[\d().-]*\d)?$/;
// RFC 3966 `extension`: one or more phone digits (digits and visual separators), at least one a digit.
// The leading class excludes digits so the pattern stays linear on a long non-matching value.
const TEL_EXTENSION = /^[().-]*\d[\d().-]*$/;
// The value of any other parameter, such as `phone-context=example.com`.
const TEL_PARAMETER_VALUE = /^[a-z0-9.+-]+$/i;
const TEL_PARAMETER = /^([a-z0-9-]+)=(.+)$/i;

const isTelParameterValid = (parameter: string): boolean => {
  const match = TEL_PARAMETER.exec(parameter);
  if (!match) return false;
  const [, name, value] = match;
  return (name.toLowerCase() === "ext" ? TEL_EXTENSION : TEL_PARAMETER_VALUE).test(value);
};

const getTelIssue = (url: string): string | null => {
  const [subscriber, ...parameters] = url.slice("tel:".length).split(";");
  return TEL_SUBSCRIBER.test(subscriber) && parameters.every(isTelParameterValid)
    ? null
    : "tel: link must include a valid phone number";
};

const SAFE_LINK_SCHEME_ERROR = "URL must start with http://, https://, mailto: or tel:";
const URL_SCHEME = /^([a-z][a-z0-9+.-]*):/i;

const decodeUrlIfPossible = (url: string): string => {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
};

type TSafeLinkValidator = (url: string) => string | null;

// The write-time scheme allowlist: `http`/`https` for web links, plus `mailto` and `tel`, which are
// legitimate link targets and cannot execute script. The render-time gate in
// `packages/survey-ui/src/lib/url.ts` mirrors the same four protocols; that package cannot import this
// one, so `packages/surveys/src/lib/safe-link-url-parity.test.ts` holds the two lists equal.
const SAFE_LINK_VALIDATORS = new Map<string, TSafeLinkValidator>([
  ["http:", getWebUrlIssue],
  ["https:", getWebUrlIssue],
  ["mailto:", getMailtoIssue],
  ["tel:", getTelIssue],
]);

/**
 * True when a user-authored link target is safe to hand to `window.open()`, `location.replace()` or an
 * `href`.
 *
 * `z.url()` only checks that the value parses as a URL, and `new URL()` happily accepts `javascript:`,
 * `data:` and `vbscript:` — so validating a link field with `z.url()` turns it into stored XSS. Parsing
 * (rather than a prefix/regex test) also normalizes obfuscated schemes such as `java\tscript:`, which a
 * `startsWith` check would wave through.
 *
 * This is the render-time safety gate only; whether a value is a properly formatted link of one of
 * those schemes is checked on write by `getSafeLinkUrlIssue` (`safeUrlRefinement` / `getZSafeUrl`).
 */
export const isSafeLinkUrl = (url: string): boolean => {
  try {
    return SAFE_LINK_VALIDATORS.has(new URL(url.trim()).protocol);
  } catch {
    return false;
  }
};

/**
 * The issue with a stored link target, or null when it is properly formatted. The allowed schemes are
 * `http://`, `https://`, `mailto:` and `tel:` — the renderer's own allowlist (`isSafeLinkUrl`) — and each
 * has to be a real URL of that kind: a web link with a valid host, a mailto with a valid recipient, or a
 * tel with a phone number. CTA URLs must not carry recall tokens: the runtime resolves recall only in
 * ending-card links and redirects, never in `buttonUrl`.
 */
export const getSafeLinkUrlIssue = (url: string): string | null => {
  const trimmedUrl = url.trim();
  if (/\s/.test(trimmedUrl)) return "URL must not contain spaces";
  if (trimmedUrl.includes(RECALL_PREFIX) || decodeUrlIfPossible(trimmedUrl).includes(RECALL_PREFIX)) {
    return "URL must not contain a recall value";
  }

  const scheme = URL_SCHEME.exec(trimmedUrl)?.[1]?.toLowerCase();
  const validate = scheme ? SAFE_LINK_VALIDATORS.get(`${scheme}:`) : undefined;
  return validate ? validate(trimmedUrl) : SAFE_LINK_SCHEME_ERROR;
};

export const safeUrlRefinement = (url: string, ctx: z.RefinementCtx): void => {
  const message = getSafeLinkUrlIssue(url);
  if (message) {
    ctx.addIssue({ code: "custom", message });
  }
};

export const ZEmail = z.email();

export const isValidIanaTimeZone = (value: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

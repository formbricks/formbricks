import { z } from "zod";
import { SURVEY_RECALL_ID_SOURCE } from "./surveys/form-fields";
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
//
// Deliberately not the CTA rule below (ENG-2586): the ending schemas also parse stored surveys on read
// (workflow triggers, the v3 stored survey), so tightening this rule would make surveys that already
// store an ending it accepted unreadable. Changing it needs the read/write split the CTA rule has.
export const ZEndingCardUrl = z.string().superRefine((url, ctx) => {
  endingCardUrlRefinement(url, ctx);
});

const DOMAIN_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const TOP_LEVEL_DOMAIN = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

const isIPv4 = (hostname: string): boolean => {
  const parts = hostname.split(".");
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255 && part === String(Number(part)))
  );
};

// `hostname` as `new URL` normalises it: lower-cased, unicode already punycoded, IPv6 in brackets.
const isValidHostname = (hostname: string): boolean => {
  if (hostname === "localhost" || isIPv4(hostname)) return true;
  if (hostname.startsWith("[") && hostname.endsWith("]")) return true;

  const labels = hostname.split(".");
  if (labels.length < 2) return false;
  const topLevelDomain = hostname.slice(hostname.lastIndexOf(".") + 1);
  return labels.every((label) => DOMAIN_LABEL.test(label)) && TOP_LEVEL_DOMAIN.test(topLevelDomain);
};

const RECALL_TOKEN_START = new RegExp(`#recall:${SURVEY_RECALL_ID_SOURCE}/fallback:`, "y");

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

export const endingCardUrlRefinement = (url: string, ctx: z.RefinementCtx): void => {
  // Trim the URL to handle trailing/leading spaces
  const trimmedUrl = url.trim();
  const protocol = ["https://", "http://"].find((prefix) => trimmedUrl.startsWith(prefix));

  if (!protocol) {
    ctx.addIssue({
      code: "custom",
      message: "URL must start with http:// or https://",
    });
    return;
  }

  // The fallback is where a respondent without the value lands, so that is the host to check. Only a
  // host made entirely of recall values with no fallback is unknown until the survey runs.
  const resolvedUrl = resolveRecallFallbacks(trimmedUrl);
  const hostIsFullyDynamic =
    trimmedUrl.startsWith(`${protocol}#recall:`) && /^(?:[/?#]|$)/.test(resolvedUrl.slice(protocol.length));
  if (resolvedUrl !== trimmedUrl && hostIsFullyDynamic) return;

  let hostname: string;
  try {
    hostname = new URL(resolvedUrl).hostname;
  } catch {
    hostname = "";
  }

  if (!isValidHostname(hostname)) {
    ctx.addIssue({
      code: "custom",
      message: "URL must be a valid web address, like https://example.com",
    });
  }
};

// Ending card button links may also open the respondent's mail client. Redirect-to-URL endings keep
// using `ZEndingCardUrl`: a redirect replaces the survey page, which only makes sense for a web page.
export const ZEndingCardButtonLink = z.string().superRefine((url, ctx) => {
  endingCardButtonLinkRefinement(url, ctx);
});

export const endingCardButtonLinkRefinement = (url: string, ctx: z.RefinementCtx): void => {
  const trimmedUrl = url.trim();

  if (trimmedUrl.startsWith("http://") || trimmedUrl.startsWith("https://")) {
    endingCardUrlRefinement(url, ctx);
    return;
  }

  if (!trimmedUrl.startsWith("mailto:")) {
    ctx.addIssue({
      code: "custom",
      message: "URL must start with http://, https:// or mailto:",
    });
    return;
  }

  const recipients = trimmedUrl.slice("mailto:".length).split("?")[0];
  if (!areMailtoRecipientsValid(recipients)) {
    ctx.addIssue({
      code: "custom",
      message: "mailto: link must include a valid email address",
    });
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
const RECALL_ID_PATTERN = new RegExp(`^${SURVEY_RECALL_ID_SOURCE}$`);

// A recipient filled in from a recall value is only known at response time. It must use the grammar the
// survey renderer resolves (`#recall:<id>/fallback:<text>#`), and its fallback, which is what the link
// uses when there is no answer, must itself be a valid address.
const isRecallRecipient = (recipient: string): boolean => {
  if (!recipient.startsWith(RECALL_PREFIX) || !recipient.endsWith("#")) return false;
  const body = recipient.slice(RECALL_PREFIX.length, -1);
  const markerIndex = body.indexOf(RECALL_FALLBACK_MARKER);
  if (markerIndex < 0) return false;
  const id = body.slice(0, markerIndex);
  const fallback = body.slice(markerIndex + RECALL_FALLBACK_MARKER.length);
  return RECALL_ID_PATTERN.test(id) && !fallback.includes("#") && isEmailAddressShape(fallback);
};

// A malformed token is no address either, though its fallback can give it the shape of one.
const isMailtoRecipientValid = (recipient: string): boolean =>
  recipient.startsWith(RECALL_PREFIX) ? isRecallRecipient(recipient) : isEmailAddressShape(recipient);

const areMailtoRecipientsValid = (recipients: string): boolean => {
  if (recipients.length === 0) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(recipients);
  } catch {
    return false;
  }
  return decoded.split(",").every(isMailtoRecipientValid);
};

const INVALID_WEB_URL = "URL must be a valid web address, like https://example.com";

/** The issue with a CTA web link, or null when it is a valid `http://` / `https://` address. */
const getWebUrlIssue = (url: string): string | null => {
  const trimmedUrl = url.trim();
  const protocol = ["https://", "http://"].find((prefix) => trimmedUrl.toLowerCase().startsWith(prefix));
  if (!protocol) return "URL must start with http:// or https://";

  // Normalize a standard case-insensitive scheme so the shared validator sees the canonical form;
  // the stored value is left as the author wrote it.
  return isWebUrl(`${protocol}${trimmedUrl.slice(protocol.length)}`) ? null : INVALID_WEB_URL;
};

// CTA mailto recipients: literal addresses only, since `getSafeLinkUrlIssue` refuses recall values first.
// An encoded comma must not split one recipient into two.
const areCtaMailtoRecipientsValid = (recipients: string): boolean => {
  if (recipients.length === 0) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(recipients);
  } catch {
    return false;
  }
  const decodedRecipients = decoded.split(",");
  return (
    recipients.split(",").length === decodedRecipients.length && decodedRecipients.every(isEmailAddressShape)
  );
};

const getMailtoIssue = (url: string): string | null => {
  const recipients = url.slice("mailto:".length).split("?")[0];
  return areCtaMailtoRecipientsValid(recipients) ? null : "mailto: link must include a valid email address";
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

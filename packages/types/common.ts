import { z } from "zod";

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

/**
 * True when a user-authored link target is safe to hand to `window.open()`, `location.replace()` or an
 * `href`.
 *
 * `z.url()` only checks that the value parses as a URL, and `new URL()` happily accepts `javascript:`,
 * `data:` and `vbscript:` — so validating a link field with `z.url()` turns it into stored XSS. Parsing
 * (rather than a prefix/regex test) also normalizes obfuscated schemes such as `java\tscript:`, which a
 * `startsWith` check would wave through.
 *
 * The scheme set is an allowlist: `http`/`https` for web links, plus `mailto` and `tel`, which are
 * legitimate CTA targets, cannot execute script, and are already tolerated by `safeUrlRefinement`.
 */
export const isSafeLinkUrl = (url: string): boolean => {
  try {
    const { protocol } = new URL(url.trim());
    return protocol === "https:" || protocol === "http:" || protocol === "mailto:" || protocol === "tel:";
  } catch {
    return false;
  }
};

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
  const fallback = body.slice(markerIndex + RECALL_FALLBACK_MARKER.length);
  return RECALL_ID_PATTERN.test(id) && !fallback.includes("#") && isEmailAddressShape(fallback);
};

const isMailtoRecipientValid = (recipient: string): boolean =>
  isRecallRecipient(recipient) || isEmailAddressShape(recipient);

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

/** Simple IPv4 validation instead of complex regex: four dot-separated numbers from 0 to 255. */
const isIpv4Address = (parts: string[]): boolean =>
  parts.length === 4 &&
  parts.every((part) => {
    const num = parseInt(part, 10);
    return !isNaN(num) && num >= 0 && num <= 255 && part === num.toString();
  });

/**
 * A valid top-level domain (at least 2 characters after the last dot, for example: .com, .uk, .de,
 * etc.). It must contain valid domain characters only. Supports punycode TLDs (IDNs), which can
 * contain hyphens and numbers. The DNS label limit is 63 characters, but most TLDs are much shorter.
 */
const isValidTld = (tld: string): boolean =>
  tld.length >= 2 &&
  tld.length <= 63 &&
  /^[a-zA-Z0-9-]+$/.test(tld) &&
  !tld.startsWith("-") &&
  !tld.endsWith("-");

/** Whether a URL's hostname has a valid domain structure (or is localhost, IPv6 or IPv4). */
const isValidUrlHostname = (hostname: string): boolean => {
  // Check if it's localhost (allow for easy recall testing on self-hosted environments)
  if (hostname === "localhost") return true;

  // Check if it's an IPv6 address (simplified check for bracket notation)
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const ipv6 = hostname.slice(1, -1);
    // Basic IPv6 validation - common cases like ::1, ::, and basic hex:hex format
    if (ipv6 === "::1" || ipv6 === "::" || /^[0-9a-fA-F:]+$/.test(ipv6)) return true;
  }

  // For regular domain names, require proper structure
  if (!hostname.includes(".")) return false;

  const parts = hostname.split(".");

  if (isIpv4Address(parts)) return true;

  if (!isValidTld(parts[parts.length - 1])) return false;

  // Special case: if we have www.something, ensure "something" is not just a single part
  // www.domain should be www.domain.tld (at least 3 parts total)
  if (parts[0].toLowerCase() === "www" && parts.length < 3) return false;

  // Check if all parts are valid (no empty parts between dots)
  if (parts.some((part) => part.length === 0)) return false;

  // Ensure we have at least a domain name + TLD (minimum 2 parts)
  if (parts.length < 2) return false;

  // Validate each part contains only valid domain characters
  const domainRegex = /^[a-zA-Z0-9-]+$/;
  return parts.every((part) => domainRegex.test(part) && !part.startsWith("-") && !part.endsWith("-"));
};

const validateMailtoUrl = (url: string, ctx: z.RefinementCtx): void => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "mailto:") {
      ctx.addIssue({
        code: "custom",
        message: "Invalid mailto URL format",
      });
    }
  } catch {
    ctx.addIssue({
      code: "custom",
      message: "Invalid mailto URL format",
    });
  }
};

/** The hostname of `url`, or null when it does not parse. */
const parseHostname = (url: string): string | null => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

export const safeUrlRefinement = (url: string, ctx: z.RefinementCtx): void => {
  if (url.includes(" ") || url.endsWith(" ") || url.startsWith(" ")) {
    ctx.addIssue({
      code: "custom",
      message: "URL must not contain spaces",
    });
  }

  // early recall check for better user feedback
  if (url.startsWith("#recall:")) {
    ctx.addIssue({
      code: "custom",
      message: "URL must not start with a recall value",
    });
  }

  // Allow localhost for easy recall testing on self-hosted environments and mailto links
  if (!url.startsWith("https://") && !url.startsWith("http://localhost") && !url.startsWith("mailto:")) {
    ctx.addIssue({
      code: "custom",
      message: "URL must start with https:// or mailto:",
    });
  }

  // Skip further validation for mailto URLs as they have different structure
  if (url.startsWith("mailto:")) {
    validateMailtoUrl(url, ctx);
    return;
  }

  const hostname = parseHostname(url);

  // Check if recall information appears in the hostname (not allowed)
  if (hostname?.includes("#recall:")) {
    ctx.addIssue({
      code: "custom",
      message: "Recall information must appear after the domain, not within it",
    });
    return;
  }

  // Validate domain structure
  if (hostname === null || (hostname && !isValidUrlHostname(hostname))) {
    ctx.addIssue({
      code: "custom",
      message: "URL is not valid",
    });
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

import { parse } from "tldts";

// Free text that someone other than the recipient chose, shown in an email Formbricks sends from its own
// domain: an inviter's profile name, a survey's name in the verify-email link. Spam put into fields like
// these rides the sender's reputation, so the email bounds and de-links what it shows instead of trusting
// the stored value. Names from SSO or older accounts are not guaranteed to satisfy `ZUserName`, and
// survey names have no length limit at all.
export const MAX_EMAIL_DISPLAY_TEXT_LENGTH = 60;

// Control characters, line/paragraph separators and bidi controls that can reorder or hide text.
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu;
// Invisible format characters (zero-width space, word joiner, joiners, soft hyphen, BOM). They are removed
// rather than spaced so `https:<U+200B>//host` becomes a contiguous URL again before the link check runs,
// and a name that reads as one word still does.
const INVISIBLE_FORMAT_CHARACTERS = /\p{Cf}/gu;
// Scheme URLs, `www.` hosts and email addresses. Checked per whitespace-delimited token with plain
// string searches: a single regex for all three backtracks quadratically on a long name that has no
// `@` or `://`, and the stored name is not length-bounded.
const isLinkLike = (token: string): boolean => {
  const lowerCased = token.toLowerCase();
  if (lowerCased.includes("://") || lowerCased.includes("www.")) {
    return true;
  }

  const atIndex = token.indexOf("@");
  const lastDotIndex = token.lastIndexOf(".");
  if (atIndex > 0 && lastDotIndex > atIndex + 1 && lastDotIndex < token.length - 1) {
    return true;
  }
  return isBareDomain(token);
};

const DOMAIN_LABEL = /^[\p{L}\p{N}-]+$/u;
const NON_HOST_CHARACTERS = /[^\p{L}\p{N}.-]+/u;

// RFC 2606 reserves these for documentation and tests. Mail clients still linkify them, so they are stripped
// like a real top-level domain even though the public suffix list does not carry them.
// A Set, not an object: an object lookup would also find inherited keys such as `constructor`.
const RESERVED_TOP_LEVEL_DOMAINS: ReadonlySet<string> = new Set(["example", "invalid", "localhost", "test"]);

const isDomainLike = (piece: string): boolean => {
  // Trailing dots trimmed by hand: `/\.+$/` retries from every dot and is quadratic on a run of them.
  let end = piece.length;
  while (end > 0 && piece[end - 1] === ".") end--;
  const candidate = piece.slice(0, end);
  const labels = candidate.split(".");
  if (labels.length < 2 || !labels.every((label) => DOMAIN_LABEL.test(label))) {
    return false;
  }
  // A delegated top-level domain is what a mail client turns into a link. Testing against the public suffix
  // list keeps ordinary dotted names — `john.doe`, `J.Smith`, `Anna.Müller`, `Dr.Smith` — out of the
  // stripper, while `spam.example`, `evil.com` and `win.spam.co.uk` still go. Lower-cased first: `tldts` does
  // not fold case for a non-ASCII suffix, so `foo.РФ` would miss the lookup that `foo.рф` hits.
  if (parse(candidate.toLowerCase(), { allowPrivateDomains: false }).isIcann) {
    return true;
  }
  return RESERVED_TOP_LEVEL_DOMAINS.has((labels.at(-1) ?? "").toLowerCase());
};

// Bare domains such as `spam.example`, `(spam.example)` or `Anna,spam.example/offer`, which most mail clients
// turn into links. The token is cut at every character a host cannot contain and each piece is checked,
// all with linear scans.
const isBareDomain = (token: string): boolean => token.split(NON_HOST_CHARACTERS).some(isDomainLike);

export const toEmailDisplayText = (text: string, fallback: string): string => {
  const cleaned = text
    .replaceAll(HIDDEN_CHARACTERS, " ")
    .replaceAll(INVISIBLE_FORMAT_CHARACTERS, "")
    .split(/\s+/u)
    .filter((token) => token && !isLinkLike(token))
    .join(" ");

  if (!cleaned) {
    return fallback;
  }

  const characters = Array.from(cleaned);
  if (characters.length <= MAX_EMAIL_DISPLAY_TEXT_LENGTH) {
    return cleaned;
  }

  // The ellipsis counts toward the cap, so the result never exceeds MAX_EMAIL_DISPLAY_TEXT_LENGTH.
  return `${characters
    .slice(0, MAX_EMAIL_DISPLAY_TEXT_LENGTH - 1)
    .join("")
    .trimEnd()}…`;
};

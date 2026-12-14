import "server-only";
import sanitizeHtml from "sanitize-html";
import { sanitizeEmailHtml } from "@/modules/email/lib/survey-response-email";

/**
 * A brand kit's email footer text keeps bold, italic, links and line breaks (paragraphs and `<br>`), no
 * lists, no headings (ENG-7911). Narrowed on write to these tags and to a link's target, then run through
 * the Send email body sanitizer (`sanitizeEmailHtml`, which also keeps a link to web and email addresses only and
 * drops the author's `style`). Narrowing first drops the button marker before that sanitizer would send
 * the link as a button (ENG-7920). No button marker or inline style is stored: the link color is written
 * when the email is built, from the resolved email style.
 */
const FOOTER_NARROWING: sanitizeHtml.IOptions = {
  allowedTags: ["p", "span", "br", "b", "strong", "i", "em", "a"],
  allowedAttributes: { a: ["href", "rel", "target"], "*": ["dir", "class"] },
  // `mailto` as well: the footer editor accepts an email link, as the email renderer keeps it.
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: { a: ["http", "https", "mailto"] },
};

/**
 * The footer HTML a kit stores: `html` sanitized to the footer's tags, or `null` when nothing visible is
 * left (an emptied editor still sends an empty paragraph).
 */
export const sanitizeBrandKitEmailFooter = (html: string): string | null => {
  const sanitized = sanitizeEmailHtml(sanitizeHtml(html, FOOTER_NARROWING));
  const visible = sanitizeHtml(sanitized, { allowedTags: [], allowedAttributes: {} })
    .replaceAll("&nbsp;", " ")
    .trim();
  return visible === "" ? null : sanitized;
};

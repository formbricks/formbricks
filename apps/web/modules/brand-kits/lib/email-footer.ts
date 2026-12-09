import "server-only";
import sanitizeHtml from "sanitize-html";
import { SANITIZE_OPTIONS } from "@/modules/email/lib/survey-response-email";

/**
 * A brand kit's email footer text keeps bold, italic, links and line breaks (paragraphs and `<br>`), no
 * lists, no headings (ENG-7911). Sanitized on write with the Send email body sanitizer's link rules, so
 * a link targets a web address only, narrowed to these tags. No `style` and no button marker survive: the
 * link color is written when the email is built, from the resolved email style.
 */
const FOOTER_TAGS = new Set(["p", "span", "br", "b", "strong", "i", "em", "a"]);

const FOOTER_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: (SANITIZE_OPTIONS.allowedTags || []).filter((tag) => FOOTER_TAGS.has(tag)),
  allowedAttributes: { a: ["href", "rel", "target"], "*": ["dir", "class"] },
  allowedSchemes: SANITIZE_OPTIONS.allowedSchemes,
  allowedSchemesByTag: SANITIZE_OPTIONS.allowedSchemesByTag,
};

/**
 * The footer HTML a kit stores: `html` sanitized to the footer's tags, or `null` when nothing visible is
 * left (an emptied editor still sends an empty paragraph).
 */
export const sanitizeBrandKitEmailFooter = (html: string): string | null => {
  const sanitized = sanitizeHtml(html, FOOTER_SANITIZE_OPTIONS);
  const visible = sanitizeHtml(sanitized, { allowedTags: [], allowedAttributes: {} })
    .replaceAll("&nbsp;", " ")
    .trim();
  return visible === "" ? null : sanitized;
};

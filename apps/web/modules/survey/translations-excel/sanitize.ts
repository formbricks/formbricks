import DOMPurify from "isomorphic-dompurify";
import { SURVEY_HTML_SANITIZE_CONFIG, sanitizeSurveyHtml } from "@formbricks/survey-ui/sanitize";
import { getLegacyTextContent, isValidHTML } from "@formbricks/types/surveys/validation";
import { isTextWithinImportLimits, sanitizeText } from "@/modules/survey/import/core/sanitize-text";
import type { TTranslationsIssue, TTranslationsIssueCode } from "./types";

/**
 * Sanitizing one translations cell (ENG-4009). Rich-text cells are stored HTML from outside Formbricks,
 * so they go through the same allowlist the survey renderer applies (`SURVEY_HTML_SANITIZE_CONFIG`), not
 * the narrower follow-up-email allowlist: a translator's underline, highlight, heading or `mailto:` link
 * must survive. Plain fields are neutralized so a value like `<img onerror=…>` shows as typed.
 *
 * What the allowlist removes is read from DOMPurify and reported as a warning, so the preview can flag the
 * row instead of silently changing the translator's formatting.
 */

const ACTIVE_TAGS = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "noscript",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "template",
  "style",
]);
const MEDIA_TAGS = new Set([
  "img",
  "image",
  "picture",
  "svg",
  "video",
  "audio",
  "source",
  "track",
  "canvas",
  "map",
  "area",
]);
// DOMPurify wraps a `FORCE_BODY` parse in its own `<remove>` and `<body>`, which say nothing about the
// text; `html`/`head` are the parser's wrappers too.
const STRUCTURAL_TAGS = new Set(["body", "html", "head", "remove"]);
const HAS_LINK = /<a[\s>]/i;

// `FORCE_BODY` keeps a leading `<script>`/`<style>` in the fragment, where DOMPurify removes and reports
// it; without it the parser moves it into a head the sanitizer never reports.
const RICH_CONFIG = { ...SURVEY_HTML_SANITIZE_CONFIG, FORCE_BODY: true as const };
const NO_LINKS_CONFIG = {
  ...RICH_CONFIG,
  ALLOWED_TAGS: SURVEY_HTML_SANITIZE_CONFIG.ALLOWED_TAGS.filter((tag) => tag !== "a"),
  ALLOWED_ATTR: SURVEY_HTML_SANITIZE_CONFIG.ALLOWED_ATTR.filter(
    (attribute) => attribute !== "href" && attribute !== "target"
  ),
};

/**
 * The words an HTML fragment renders, with its entities decoded (`5 &lt; 10` → `5 < 10`). The wrapper gives
 * the shared helper an element to parse, which is how it takes the text-content path. The legacy helper
 * keeps the translator's whitespace, since the result is stored as the cell's value.
 */
const decodedText = (fragment: string): string => getLegacyTextContent(`<p>${fragment}</p>`);

/** A value with no element as one paragraph the renderer shows, characters rather than entities. */
const asParagraph = (text: string): string => `<p>${text}</p>`;

/** What an HTML parser takes for the start of a tag, comment or declaration (`<a`, `</`, `<!`, `<?`). */
const TAG_START = /<[a-z!/?]/i;
// A character reference the text still spells out (`&copy;`, `&#169;`). Stored as plain text, the two
// readers disagree on it: the survey's text path shows the reference, Manage translations injects HTML and
// shows the character. Wrapping the escaped value keeps both showing the reference.
const HAS_CHARACTER_REFERENCE = /&(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});/;

export type TSanitizedTranslationCell = { tooLong: true } | { value: string; issues: TTranslationsIssue[] };

const warning = (code: TTranslationsIssueCode, params?: TTranslationsIssue["params"]) => ({
  code,
  severity: "warning" as const,
  params,
});

const elementIssue = (element: Node): TTranslationsIssue | null => {
  const tag = element.nodeName.toLowerCase();
  if (STRUCTURAL_TAGS.has(tag)) return null;
  if (ACTIVE_TAGS.has(tag)) return warning("script_stripped", { element: tag });
  return warning("formatting_stripped", { element: MEDIA_TAGS.has(tag) ? "image" : "formatting" });
};

const attributeIssue = (name: string): TTranslationsIssue | null => {
  // The editor wraps rich text in `<span style="white-space: pre-wrap;">`; the renderer strips inline styles
  // itself, so dropping one here changes nothing a respondent sees and would warn on every exported cell.
  if (name === "style") return null;
  return name === "href"
    ? warning("link_stripped", { attribute: name })
    : warning("formatting_stripped", { attribute: name });
};

type TRemovedEntry = (typeof DOMPurify.removed)[number];

const removedIssue = (entry: TRemovedEntry): TTranslationsIssue | null => {
  if ("element" in entry && entry.element) return elementIssue(entry.element);
  if ("attribute" in entry && entry.attribute) return attributeIssue(entry.attribute.name.toLowerCase());
  return null;
};

const richTextIssues = (): TTranslationsIssue[] => {
  const issues = new Map<TTranslationsIssueCode, TTranslationsIssue>();
  for (const entry of DOMPurify.removed) {
    const issue = removedIssue(entry);
    if (issue) issues.set(issue.code, issue);
  }
  return [...issues.values()];
};

const sanitizeRichTextCell = (
  raw: string,
  allowExternalUrls: boolean
): { value: string; issues: TTranslationsIssue[] } => {
  // The survey renderer's allowlist, applied directly so DOMPurify's `removed` list names what it took
  // out. The renderer runs the same pass again at render time; `sanitizeSurveyHtml` also rewrites link
  // targets and adds `rel`, so the stored value is the renderer's canonical form rather than a variant
  // the renderer would change later. Without `RETURN_TRUSTED_TYPE` the sanitizer returns a string.
  let value: string = DOMPurify.sanitize(raw, RICH_CONFIG);
  const issues = richTextIssues();
  // Only a cell with a link needs the renderer's link hook; a cell without one is already canonical.
  if (HAS_LINK.test(value)) value = sanitizeSurveyHtml(value);
  if (!allowExternalUrls && HAS_LINK.test(value)) {
    value = DOMPurify.sanitize(value, NO_LINKS_CONFIG);
    issues.push(warning("link_stripped", { reason: "external_urls_not_allowed" }));
  }
  // The renderer shows a value with no element as plain text, where entity-encoded characters stay visible
  // (`5 &lt; 10`). Plain words are stored as the words, which keeps a translator's text plain; escaped
  // markup that would parse as HTML is wrapped in a paragraph instead, so the renderer shows the characters
  // (`&lt;b&gt;` as text, not bold) and the removal warnings stay. Empty results stay empty.
  if (!isValidHTML(value) && value.trim() !== "") {
    const decoded = decodedText(value);
    // A `<` a browser would read as the start of a tag stays escaped: node-html-parser misses tags a browser
    // accepts, such as `<svg/onload=…>`, so `isValidHTML` alone would let those through as live markup.
    value =
      TAG_START.test(decoded) || isValidHTML(decoded) || HAS_CHARACTER_REFERENCE.test(decoded)
        ? asParagraph(value)
        : decoded;
  }
  return { value, issues };
};

const sanitizePlainTextCell = (
  raw: string
): { tooLong: true } | { value: string; issues: TTranslationsIssue[] } => {
  const result = sanitizeText(raw, "plain");
  if (result.tooLong) return { tooLong: true };
  const issues: TTranslationsIssue[] = [];
  if (result.escaped) issues.push(warning("markup_escaped"));
  for (const dropped of result.dropped) {
    issues.push(
      dropped === "script_dropped"
        ? warning("script_stripped", { element: "script" })
        : warning("formatting_stripped", {
            element: dropped === "image_dropped" ? "image" : "formatting",
          })
    );
  }
  return { value: result.text, issues };
};

export const sanitizeTranslationCell = ({
  raw,
  isRichText,
  allowExternalUrls,
}: {
  raw: string;
  isRichText: boolean;
  allowExternalUrls: boolean;
}): TSanitizedTranslationCell => {
  // An empty cell means "leave this text alone" and holds nothing to clean. Sanitizing it anyway made
  // DOMPurify parse an empty comment and report it as removed formatting, on every blank cell.
  if (raw.trim() === "") return { value: "", issues: [] };
  // Both paths parse; check the length and tag budget before any parser sees the cell.
  if (!isTextWithinImportLimits(raw)) return { tooLong: true };
  const sanitized = isRichText ? sanitizeRichTextCell(raw, allowExternalUrls) : sanitizePlainTextCell(raw);
  if ("tooLong" in sanitized) return { tooLong: true };
  return { value: sanitized.value, issues: sanitized.issues };
};

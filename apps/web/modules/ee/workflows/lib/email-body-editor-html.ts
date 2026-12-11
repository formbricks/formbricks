// Index scans, not `/<[a-z][\s\S]*>/i`: that pattern is O(N^2) on a long run of `<a` with no `>`,
// since the greedy `[\s\S]*` rescans to the end from every one. Identical predicate — `[\s\S]*`
// matches anything, so the regex holds exactly when some `<` + letter is followed later by any `>`,
// i.e. when the LAST `>` sits after the FIRST `<letter`.
const HTML_OPENING_TAG_PATTERN = /<[a-z]/i;

const containsHtmlTag = (value: string): boolean => {
  const openingTag = HTML_OPENING_TAG_PATTERN.exec(value);
  if (!openingTag) return false;

  return value.lastIndexOf(">") > openingTag.index + 1;
};

const escapeHtml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * A Send email step's body as the recall Editor loads it: as HTML, since its root can only hold block nodes.
 * Recall-token bodies are already `<p>…</p>` HTML and pass through untouched; legacy plain-text bodies (e.g.
 * the seed's "Hi there…") are escaped and wrapped in paragraphs so Lexical doesn't crash on a bare text node
 * ("Only element or decorator nodes can be inserted to the root node").
 */
export const toEmailBodyEditorHtml = (body: string): string => {
  if (!body) return "";
  if (containsHtmlTag(body)) return body;
  return body
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replaceAll("\n", "<br>")}</p>`)
    .join("");
};

import DOMPurify from "dompurify";

// An instance of its own: hooks the app adds to the shared one while it sanitizes must not run here, nor
// must these checks overwrite the shared one's `removed`.
let purifier: ReturnType<typeof DOMPurify> | undefined;

// Elements whose meaning depends on where the markup lands, which this check cannot know:
// - parsed as body content, document and table parts lose their tag, and a handler on it goes unseen
// - the content of raw-text elements is only text in HTML, but becomes elements inside an SVG
// A <style> would also break the page's own `style-src` when parsed, and so be reported as a violation.
const CONTEXT_DEPENDENT_ELEMENTS = new Set(
  (
    "html head body frameset caption colgroup col tbody thead tfoot tr td th " +
    "textarea title style xmp noscript noembed noframes iframe plaintext"
  ).split(" ")
);
const TAG_NAMES = /<([a-z][^\s/>]*)/gi;

const dependsOnContext = (html: string): boolean =>
  [...html.matchAll(TAG_NAMES)].some(([, name]) => CONTEXT_DEPENDENT_ELEMENTS.has(name.toLowerCase()));

/**
 * Whether markup holds nothing DOMPurify would strip, so assigning it as it is cannot run code. It answers
 * the Trusted Types `default` policy (`bootstrap-script.ts`), which must not change what it is given.
 */
export const isSafeHtml = (html: string): boolean => {
  // Our code writes none of them as a string, except into the email preview (its own policy).
  if (dependsOnContext(html)) return false;

  purifier ??= DOMPurify(window);
  // FORCE_BODY keeps a leading <script> where DOMPurify looks: the parser would move it into <head>.
  // `target` is dropped by default over reverse tabnabbing, which browsers now prevent, not over scripts.
  purifier.sanitize(html, { ADD_ATTR: ["target"], FORCE_BODY: true });
  // FORCE_BODY works by prepending one <remove> element, which DOMPurify lists first. Any other is not ours.
  const [first, ...others] = purifier.removed;
  const isOwnMarker = !first || ("element" in first && first.element.nodeName === "REMOVE");
  return isOwnMarker && others.length === 0;
};

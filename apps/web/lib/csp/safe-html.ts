import DOMPurify from "dompurify";

// An instance of its own: hooks the app adds to the shared one while it sanitizes must not run here, nor
// must these checks overwrite the shared one's `removed`.
let purifier: ReturnType<typeof DOMPurify> | undefined;

// Elements that parse the same wherever the markup lands, which this check cannot know. Any other is
// refused: parsed as body content, a <td>, <frame> or nested <form> vanishes with its handlers, and what
// <textarea> or <select> hides there becomes elements inside an SVG. A <style> would also break the page's
// own `style-src` when parsed, and so be reported as a violation.
const CONTEXT_FREE_ELEMENTS = new Set(
  (
    "a abbr article aside b blockquote br code del div em figcaption figure footer h1 h2 h3 h4 h5 h6 " +
    "header hr i img ins kbd li main mark nav ol p pre s section small span strong sub sup u ul " +
    "svg circle defs ellipse g line path polygon polyline rect"
  ).split(" ")
);
const TAG_NAMES = /<([a-z][^\s/>]*)/gi;

const isContextFree = (html: string): boolean =>
  [...html.matchAll(TAG_NAMES)].every(([, name]) => CONTEXT_FREE_ELEMENTS.has(name.toLowerCase()));

/**
 * Whether markup holds nothing DOMPurify would strip, so assigning it as it is cannot run code. It answers
 * the Trusted Types `default` policy (`bootstrap-script.ts`), which must not change what it is given.
 */
export const isSafeHtml = (html: string): boolean => {
  if (!isContextFree(html)) return false;

  purifier ??= DOMPurify(window);
  // FORCE_BODY keeps a leading <script> where DOMPurify looks: the parser would move it into <head>.
  // `target` is dropped by default over reverse tabnabbing, which browsers now prevent, not over scripts.
  purifier.sanitize(html, { ADD_ATTR: ["target"], FORCE_BODY: true });
  // FORCE_BODY works by prepending one <remove> element, which DOMPurify lists first. Any other is not ours.
  const [first, ...others] = purifier.removed;
  const isOwnMarker = !first || ("element" in first && first.element.nodeName === "REMOVE");
  return isOwnMarker && others.length === 0;
};

import DOMPurify from "dompurify";

// An instance of its own: hooks the app adds to the shared one while it sanitizes must not run here, nor
// must these checks overwrite the shared one's `removed`.
let purifier: ReturnType<typeof DOMPurify> | undefined;

const STYLE_ELEMENT = /<style/i;

/**
 * Whether markup holds nothing DOMPurify would strip, so assigning it as it is cannot run code. It answers
 * the Trusted Types `default` policy (`bootstrap-script.ts`), which must not change what it is given.
 */
export const isSafeHtml = (html: string): boolean => {
  // Parsing a <style> breaks the page's own `style-src`, so the check itself would be reported as a
  // violation. Our code never writes one as a string, except into the email preview (its own policy).
  if (STYLE_ELEMENT.test(html)) return false;

  purifier ??= DOMPurify(window);
  // FORCE_BODY keeps a leading <script> where DOMPurify looks: the parser would move it into <head>.
  // `target` is dropped by default over reverse tabnabbing, which browsers now prevent, not over scripts.
  purifier.sanitize(html, { ADD_ATTR: ["target"], FORCE_BODY: true });
  // FORCE_BODY works by prepending a <remove> element, which DOMPurify then lists as stripped.
  return purifier.removed.every((entry) => "element" in entry && entry.element.nodeName === "REMOVE");
};

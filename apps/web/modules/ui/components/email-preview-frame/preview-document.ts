import DOMPurify from "dompurify";
import { createTrustPolicy } from "@/lib/csp/trusted-types";

// Vouches for the email while it is only parsed, and for the document built from its sanitized markup.
const previewPolicy = createTrustPolicy("formbricks-email-preview");

/**
 * Wraps a server-rendered email in the document a sandboxed `srcDoc` frame shows. The email is sanitized
 * (scripts and handlers dropped, table `bgcolor` kept), and the body is `inert`, so nothing in the preview
 * can be focused or clicked. The email's own `<body>` is kept with its sanitized attributes: a full email
 * document carries its canvas background, text color and font there. A srcDoc frame inherits the page's CSP,
 * which applies its `<style>` only with the page's nonce. Empty while there is no email.
 */
export const buildEmailPreviewDocument = (html: string, nonce: string | undefined): string => {
  if (!html || typeof DOMParser === "undefined") return "";
  // Parsing only: a document from DOMParser runs no scripts and loads nothing. Its body's attributes and
  // content are moved onto a div and sanitized as a fragment, then put back on a body element.
  const parsed = new DOMParser().parseFromString(previewPolicy.html(html), "text/html");
  const wrapper = parsed.createElement("div");
  for (const { name, value } of Array.from(parsed.body.attributes)) wrapper.setAttribute(name, value);
  wrapper.append(...Array.from(parsed.body.childNodes));
  const fragment = DOMPurify.sanitize(wrapper.outerHTML, {
    ADD_ATTR: ["bgcolor", "target"],
    RETURN_DOM_FRAGMENT: true,
  });
  const sanitized = fragment.firstElementChild;
  const body = parsed.createElement("body");
  if (sanitized) {
    for (const { name, value } of Array.from(sanitized.attributes)) body.setAttribute(name, value);
    body.append(...Array.from(sanitized.childNodes));
  }
  body.setAttribute("inert", "");

  // No background on `html`: the body's own background then paints the whole frame, as a mail client shows it.
  return previewPolicy.html(`<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="only light" />
    <meta name="supported-color-schemes" content="light" />
    <style${nonce ? ` nonce="${nonce}"` : ""}>
      :root {
        color-scheme: only light;
        supported-color-schemes: light;
      }

      html, body {
        margin: 0;
        padding: 0;
        color-scheme: only light;
      }

      body {
        background: #ffffff;
      }
    </style>
  </head>
  ${body.outerHTML}
</html>`);
};

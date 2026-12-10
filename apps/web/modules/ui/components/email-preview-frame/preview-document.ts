import DOMPurify from "dompurify";

/**
 * Wraps a server-rendered email in the document a sandboxed `srcDoc` frame shows. The email is sanitized
 * (scripts and handlers dropped, table `bgcolor` kept), and the body is `inert`, so nothing in the preview
 * can be focused or clicked. The email's own `<body>` is kept with its sanitized attributes: a full email
 * document carries its canvas background, text color and font there. A srcDoc frame inherits the page's CSP,
 * which applies its `<style>` only with the page's nonce. Empty while there is no email.
 */
export const buildEmailPreviewDocument = (html: string, nonce: string | undefined): string => {
  if (!html) return "";
  // The sanitized `<html>` element, in DOMPurify's own detached document; parsing always gives it a body.
  const sanitized = DOMPurify.sanitize(html, {
    ADD_ATTR: ["bgcolor", "target"],
    WHOLE_DOCUMENT: true,
    RETURN_DOM: true,
  });
  const body = sanitized.querySelector("body") ?? sanitized;
  body.setAttribute("inert", "");

  // No background on `html`: the body's own background then paints the whole frame, as a mail client shows it.
  return `<!DOCTYPE html>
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
</html>`;
};

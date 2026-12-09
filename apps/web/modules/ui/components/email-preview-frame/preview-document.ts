import DOMPurify from "dompurify";

/**
 * Wraps a server-rendered email in the document a sandboxed `srcDoc` frame shows. The email is sanitized
 * (scripts and handlers dropped, table `bgcolor` kept), and the body is `inert`, so nothing in the preview
 * can be focused or clicked. A srcDoc frame inherits the page's CSP, which applies its `<style>` only with
 * the page's nonce. Empty while there is no email.
 */
export const buildEmailPreviewDocument = (html: string, nonce: string | undefined): string => {
  if (!html) return "";
  const sanitizedHtml = DOMPurify.sanitize(html, { ADD_ATTR: ["bgcolor", "target"] });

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
        background: #ffffff;
        color-scheme: only light;
      }
    </style>
  </head>
  <body inert>${sanitizedHtml}</body>
</html>`;
};

// The policy of the paths proxy.ts does not run on (see the first `headers()` rules).
const ASSET_PATH_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";

// Shared by every cacheable `/js/*` rule below (the bundles, the locale JSON, the signature font), so a
// change to how they are cached or shared cross-origin lands on all of them at once.
const JS_ASSET_CACHE_CONTROL =
  "public, max-age=3600, s-maxage=2592000, stale-while-revalidate=3600, stale-if-error=86400";
const JS_ASSET_CORS_HEADERS = [
  { key: "Access-Control-Allow-Origin", value: "*" },
  { key: "Vary", value: "Accept-Encoding" },
];

export async function getHeaders() {
  // Upload extensions whose browser viewer needs `sandbox` off (see the `/storage` rules below). The
  // media list must match the audio/video types in `mimeTypes` (packages/types/storage.ts), which
  // lib/next-config-csp.test.ts checks. Header matching ignores case unless
  // `experimental.caseSensitiveRoutes` is on; each letter matches either case so the rules hold both
  // ways.
  const anyCase = (extension) =>
    extension.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
  const UPLOADED_MEDIA_EXTENSIONS = ["mp4", "mov", "avi", "mkv", "webm", "mp3"].map(anyCase).join("|");
  const UPLOADED_PDF_EXTENSION = anyCase("pdf");
  const UPLOADED_FILE_UNSANDBOXED_EXTENSIONS = `${UPLOADED_PDF_EXTENSION}|${UPLOADED_MEDIA_EXTENSIONS}`;

  return [
    // Pages get their Content-Security-Policy from proxy.ts, built per request around a nonce
    // (lib/csp/content-security-policy.ts), including `frame-ancestors`. X-Frame-Options mirrors it for
    // browsers without CSP framing support.
    {
      // The paths proxy.ts's matcher skips (static assets) get no nonce policy, yet a missing one still
      // renders the app's 404 page. This policy runs none of its inline code (the page stays readable,
      // unhydrated) and loads only from this origin. Asset responses (scripts, styles, fonts, images)
      // ignore a CSP. Mirrors the matcher, so no path gets two policies.
      source: "/:prefix(js|css|images|fonts|icons|public|animated-bgs)/:path*",
      headers: [{ key: "Content-Security-Policy", value: ASSET_PATH_CSP }],
    },
    {
      source: "/_next/:kind(static|image)/:path*",
      headers: [{ key: "Content-Security-Policy", value: ASSET_PATH_CSP }],
    },
    {
      source: String.raw`/:file(favicon\.ico|sitemap\.xml|robots\.txt)`,
      headers: [{ key: "Content-Security-Policy", value: ASSET_PATH_CSP }],
    },
    {
      // Surveys (/s/*), contact survey links (/c/*) and invite links (/i/*) are embedded in iframes on any domain.
      source: "/((?!s/|c/|i/).*)",
      headers: [
        {
          key: "X-Frame-Options",
          value: "SAMEORIGIN",
        },
      ],
    },
    {
      // The SSO recovery confirmation (ENG-7395) is a one-click account change, so it may not be framed
      // at all, same origin included: a page on this origin that framed it could steer the click.
      // After the catch-all above, so this value replaces its SAMEORIGIN.
      source: "/sso-recovery/:path*",
      headers: [
        {
          key: "X-Frame-Options",
          value: "DENY",
        },
      ],
    },
    {
      // Uploaded files (ENG-7108). A stored file must never act as a page of the app: should one be
      // rendered as a document anyway, `sandbox` gives it an opaque origin and no scripts. These rules
      // have to come after the one above, because a route handler cannot set this header itself: the
      // config's CSP replaces it. Two kinds are left out of `sandbox`, as it can stop the browser's own
      // viewer for them; both are served with their real type and `nosniff`, so never parsed as HTML:
      // audio/video (Chromium's media viewer runs script) and PDFs (`sandbox` without `allow-plugins`
      // may block a plugin-based viewer such as Safari's). Both still get `default-src 'none'`, which
      // blocks every script.
      source: String.raw`/storage/:path((?!.*\.(?:${UPLOADED_FILE_UNSANDBOXED_EXTENSIONS})$).*)`,
      headers: [
        {
          key: "Content-Security-Policy",
          value: "default-src 'none'; frame-ancestors 'self'; sandbox",
        },
      ],
    },
    {
      source: String.raw`/storage/:path(.*\.(?:${UPLOADED_MEDIA_EXTENSIONS})$)`,
      headers: [
        {
          key: "Content-Security-Policy",
          value: "default-src 'none'; media-src 'self'; frame-ancestors 'self'",
        },
      ],
    },
    {
      source: String.raw`/storage/:path(.*\.(?:${UPLOADED_PDF_EXTENSION})$)`,
      headers: [
        {
          key: "Content-Security-Policy",
          value: "default-src 'none'; object-src 'self'; frame-ancestors 'self'",
        },
      ],
    },
    {
      // Public client API (JS SDK, surveys): any origin, deliberately without
      // Access-Control-Allow-Credentials — these routes read no session, and browsers
      // reject credentials paired with a wildcard origin anyway (ENG-2784).
      source: "/api/(v1|v2)/client/:path*",
      headers: [
        { key: "Access-Control-Allow-Origin", value: "*" },
        { key: "Access-Control-Expose-Headers", value: "Retry-After" },
        { key: "Access-Control-Allow-Methods", value: "GET,OPTIONS,PATCH,DELETE,POST,PUT" },
        {
          key: "Access-Control-Allow-Headers",
          value:
            "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Cache-Control",
        },
        // Lets a browser reuse a preflight result instead of repeating it after ~5 s (ENG-3775).
        // 2 h is Chromium's cap; matches the route helpers in app/lib/api/response.ts.
        { key: "Access-Control-Max-Age", value: "7200" },
      ],
    },
    {
      source: "/(.*)",
      headers: [
        {
          key: "X-Content-Type-Options",
          value: "nosniff",
        },
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains; preload",
        },
        {
          key: "Referrer-Policy",
          value: "strict-origin-when-cross-origin",
        },
        {
          key: "Permissions-Policy",
          value: "camera=(), microphone=(), geolocation=()",
        },
      ],
    },
    {
      // Everything under /js EXCEPT the survey locale bundles, the typed-signature font and the SDK
      // Core manifest, which are JSON and a font and get their own rules below. One rule has to win
      // outright: they would otherwise set Content-Type on the same path.
      source: String.raw`/js/((?!locales/|fonts/|sdk/mobile\.json).*)`,
      headers: [
        { key: "Cache-Control", value: JS_ASSET_CACHE_CONTROL },
        { key: "Content-Type", value: "application/javascript; charset=UTF-8" },
        ...JS_ASSET_CORS_HEADERS,
      ],
    },
    {
      // Survey locale bundles, fetched on demand by the survey runtime instead of being compiled into
      // the widget. Cached as long as the bundle itself: each request carries a `?v=` content hash of
      // the locale sources, so a translation change lands on a new URL rather than waiting out the CDN.
      source: "/js/locales/(.*)",
      headers: [
        { key: "Cache-Control", value: JS_ASSET_CACHE_CONTROL },
        { key: "Content-Type", value: "application/json; charset=UTF-8" },
        ...JS_ASSET_CORS_HEADERS,
      ],
    },
    {
      // The SDK Core manifest mobile shells read before downloading SDK Core (ADR 0071). It names the
      // current file by its SHA-256, so it is cached for 60 s, not 30 days: a deploy reaches apps
      // within a minute. The file it names stays under the 30-day rule above: its name holds its content
      // hash (`mobile-<sha12>.umd.cjs`), so a new file is a new URL, and a server that doesn't have it
      // answers 404, which Next.js sends with `no-store`.
      source: "/js/sdk/mobile.json",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=60, s-maxage=60, stale-while-revalidate=60, stale-if-error=60",
        },
        { key: "Content-Type", value: "application/json; charset=UTF-8" },
        ...JS_ASSET_CORS_HEADERS,
      ],
    },
    {
      // The typed-signature font (Signature element), fetched on demand by the survey runtime the first
      // time a respondent opens the Type tab. Cached like the bundle: each request carries a `?v=`
      // content hash of the font files. CORS is open because the font is requested from the host page's
      // origin when the survey is embedded through the SDK, and font loads are always cross-origin checked.
      source: String.raw`/js/fonts/(.*\.woff2)`,
      headers: [
        { key: "Cache-Control", value: JS_ASSET_CACHE_CONTROL },
        { key: "Content-Type", value: "font/woff2" },
        ...JS_ASSET_CORS_HEADERS,
      ],
    },
    {
      // The font's license text, which ships beside it as the OFL requires.
      source: String.raw`/js/fonts/(.*\.txt)`,
      headers: [
        {
          key: "Content-Type",
          value: "text/plain; charset=UTF-8",
        },
        {
          key: "Access-Control-Allow-Origin",
          value: "*",
        },
      ],
    },
    // Favicon files - long cache since they rarely change. No CORS header: browsers load icons
    // through <link rel="icon"> and <img>, which never need one, and a wildcard origin is flagged
    // by scanners as a cross-domain misconfiguration (OWASP ZAP 10098).
    {
      source: "/favicon/(.*)",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=2592000, s-maxage=31536000, immutable",
        },
      ],
    },
    // Root favicon.ico - long cache
    {
      source: "/favicon.ico",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=2592000, s-maxage=31536000, immutable",
        },
      ],
    },
    // SVG files (icons, logos) - long cache since they're usually static. Skips /favicon/, whose
    // rule above deliberately sends no CORS header; this later rule would otherwise add it back.
    {
      source: String.raw`/((?!favicon/).*)\.svg`,
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=2592000, s-maxage=31536000, immutable",
        },
        {
          key: "Content-Type",
          value: "image/svg+xml",
        },
        {
          key: "Access-Control-Allow-Origin",
          value: "*",
        },
      ],
    },
    // Image backgrounds - medium cache (might update more frequently)
    {
      source: "/image-backgrounds/(.*)",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=86400, s-maxage=2592000, stale-while-revalidate=86400",
        },
        {
          key: "Access-Control-Allow-Origin",
          value: "*",
        },
        {
          key: "Vary",
          value: "Accept-Encoding",
        },
      ],
    },
    // Video files - long cache since they're large and expensive to transfer
    {
      source: "/video/(.*)",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=604800, s-maxage=31536000, stale-while-revalidate=604800",
        },
        {
          key: "Access-Control-Allow-Origin",
          value: "*",
        },
        {
          key: "Accept-Ranges",
          value: "bytes",
        },
      ],
    },
    // Animated backgrounds (4K videos) - very long cache since they're large and immutable
    {
      source: "/animated-bgs/(.*)",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=604800, s-maxage=31536000, immutable",
        },
        {
          key: "Access-Control-Allow-Origin",
          value: "*",
        },
        {
          key: "Accept-Ranges",
          value: "bytes",
        },
      ],
    },
    // CSV templates - shorter cache since they might update with feature changes
    {
      source: "/sample-csv/(.*)",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600",
        },
        {
          key: "Content-Type",
          value: "text/csv",
        },
        {
          key: "Access-Control-Allow-Origin",
          value: "*",
        },
      ],
    },
    // Web manifest and browser config files - medium cache
    {
      source: String.raw`/(site\.webmanifest|browserconfig\.xml)`,
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
        },
        {
          key: "Access-Control-Allow-Origin",
          value: "*",
        },
      ],
    },
    // Optimize caching for other static assets in public folder (fallback)
    {
      source: "/(images|fonts|icons)/(.*)",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=31536000, s-maxage=31536000, immutable",
        },
        {
          key: "Access-Control-Allow-Origin",
          value: "*",
        },
      ],
    },
  ];
}

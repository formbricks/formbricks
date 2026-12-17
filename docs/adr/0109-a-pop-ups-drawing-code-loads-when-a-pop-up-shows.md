# A Pop-up's drawing code loads when a Pop-up shows, not with the website script

The code that draws a Pop-up, `renderPopup` with its stylesheet and focus handling and the wait for its images, is its own file, `/js/sdk/web-popup.js`, built from the web shell in a pass before the shell's own. The website script (`/js/sdk/web.umd.cjs`) loads it once per page, when a Pop-up is about to show: during the Pop-up's delay (`popup.prepare`), or on the show itself for one without a delay and for one a Feedback button or Banner opens. The script carries the file's content hash as its `?v=`, as it does for the survey renderer, so a CDN cannot hand a new script an old drawing file. A file that fails to load skips the Pop-up as a failed survey fetch does: nothing is drawn or counted, the survey slot is freed, and the next Pop-up tries again under a new URL. What decides whether a Pop-up shows (`resolvePopups`, `resolvePopupOpeners`, SDK Core's show rules, delay and counting) stays in the script.

The reason is the size of a file every page of every customer site downloads. Pop-ups were given at most 38,800 B gzip for that file over their whole project. With the Pop-up drawn by the script itself, Feedback buttons and Banners that open a Pop-up took it to 39,143 B. Moving the drawing code out took it to 36,383 B; the drawing file is 4,444 B and only pages that show a Pop-up fetch it.

This reverses a note in the web shell's size test that the Pop-up's drawing code "arrives with the shell that shows them" (from ADR 0106 and 0107's first build).

## Considered Options

- **Raise the ceiling.** Rejected: the ceiling exists because every visitor of every page pays for each byte, and most pages never show a Pop-up. Raising it is a decision outside this project.
- **Shave the opener path until it fits.** Rejected: 343 B over the ceiling with nothing left in reserve, and the next Pop-up feature would hit the same wall.
- **Load the whole Pop-up path lazily, show rules included.** Rejected: SDK Core decides on every page view whether a Pop-up shows, so that code is needed on every page anyway, and splitting it would move SDK Core's state across two files.
- **A dynamic `import()` chunk instead of a second build pass.** Rejected: the script is one UMD file served from a fixed URL, with no chunk loader and no public path a self-hosted server can be trusted to serve; the debug panel already set the pattern of a separate IIFE file read from a global.

## Consequences

- A Pop-up costs one more request on the page that shows it, mostly hidden: it is made during the Pop-up's delay and in parallel with the survey renderer and the images. A Pop-up without a delay, or opened by a press, shows after that request.
- The drawing file repeats a few creatives helpers the script also carries and compresses less well on its own, so a page that shows a Pop-up downloads about 1.7 KB more than before in all. Its own size test holds it, and the script's size test checks the drawing code does not come back into the script.
- The CSP story is unchanged: the file's `<script>` carries the page's nonce, as the survey renderer and the debug panel do.
- The editor preview imports `renderPopup` directly from `@formbricks/creatives`; only the website script loads it lazily.
- A server serving the script must serve `web-popup.js` beside it. Both come from the same build, so a self-hosted server that serves one serves the other.

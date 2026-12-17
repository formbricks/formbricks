# @formbricks/web-shell

The web shell: the browser part of the Formbricks web SDK, with SDK Core's web build
(`@formbricks/sdk-core/web`) inside. `pnpm build` runs three passes: the Pop-up's drawing code
(`dist/popup/index-popup.js`, published as `apps/web/public/js/sdk/web-popup.js`, ADR 0110), then the
shell `dist/index.umd.cjs`, which inlines its content hash for the `?v=` it loads it with, then the debug
panel `dist/index-debug.js`. The
last two are copied to `apps/web/public/js/sdk/web.umd.cjs` and `web-debug.js`. The Formbricks server
serves all three. Terms are in `GLOSSARY.md` under "SDKs".

A site switches to it by changing its script URL from `/js/formbricks.umd.cjs` (the old JS Core, untouched
until 7.0) to `/js/sdk/web.umd.cjs`. Both share the `formbricks-js` storage key in the same shape
(ADR 0072), and every `window.formbricks` method, the `init` shim, `on`/`off`, the events and the
`dataLayer` push work as before.

## What lives where

SDK Core decides (which survey to show and when, setup, sync, saved data). The shell does what needs the
browser, and talks to SDK Core only through the bridge (ADR 0070):

| File                        | Does                                                                       |
| --------------------------- | -------------------------------------------------------------------------- |
| `src/index.ts`              | Claims `window.formbricks` (`lib/global.ts`) and starts the shell          |
| `src/shell.ts`              | The `window.formbricks` methods, and the messages to and from SDK Core     |
| `src/lib/global.ts`         | Who owns `window.formbricks` when both scripts load on one page (ADR 0072) |
| `src/lib/storage.ts`        | The `formbricks-js` key                                                    |
| `src/lib/http.ts`           | The requests SDK Core asks for                                             |
| `src/lib/renderer.ts`       | The survey renderer script, its prefetch, the nonce and the live region    |
| `src/lib/survey-display.ts` | `survey.show` / `close` / `update`, and the renderer's callbacks           |
| `src/lib/events.ts`         | `on()` / `off()`, the `dataLayer` push, the debug event buffer             |
| `src/lib/page.ts`           | Debug mode, preferred languages, page facts, device facts, SPA navigation  |
| `src/lib/page-listeners.ts` | The listeners a set-up shell adds, kept for the life of the page           |
| `src/lib/no-code.ts`        | Click ("does this element match?"), exit-intent and scroll detection       |
| `src/lib/visit.ts`          | The page changes the visit counts                                          |
| `src/lib/web-storage.ts`    | The web build's own sessionStorage and localStorage keys                   |
| `src/lib/creatives.ts`      | Drawing creatives (`creative-layout.ts` places them), their events request |
| `src/lib/recaptcha.ts`      | reCAPTCHA for spam-protected surveys                                       |
| `src/lib/debug-panel.ts`    | Loads `/js/sdk/web-debug.js` under `?formbricksDebug=true`                 |
| `src/debug-panel/`          | The debug panel, its own file                                              |
| `src/lib/popup.ts`          | `popup.show` / `close`: the Pop-up and the survey in its slot              |
| `src/lib/popup-drawing.ts`  | Loads `/js/sdk/web-popup.js?v=<hash>` when a Pop-up is about to show       |
| `src/popup-drawing/`        | The Pop-up's drawing code, its own file (`src/publish/` publishes it)      |
| `src/lib/logger.ts`         | Console output                                                             |

The rules about all of these (URL filters, show conditions, the visit, which creatives show and their
counting) are in SDK Core's web build (`src/web/`). The messages only the web shell and that build
exchange are in its `src/web/messages.ts`.

## Tests

`pnpm test` runs the shell on jsdom pages with the real SDK Core web build inside, and
`src/both-scripts.test.ts` runs the real built file beside the old JS Core's: both load orders, and the
saved data going old → web shell → old. `src/bundle-size.test.ts` holds `web.umd.cjs` and the Pop-up's drawing file to their gzip budgets.

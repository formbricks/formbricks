# @formbricks/web-shell

The web shell: the browser part of the Formbricks web SDK, with SDK Core's web build
(`@formbricks/sdk-core/web`) inside. `pnpm build` writes one file, `dist/index.umd.cjs`, and copies it to
`apps/web/public/js/sdk/web.umd.cjs`, which the Formbricks server serves. Terms are in `GLOSSARY.md` under
"SDKs".

A site switches to it by changing its script URL from `/js/formbricks.umd.cjs` (the old JS Core, untouched
until 7.0) to `/js/sdk/web.umd.cjs`. Both share the `formbricks-js` storage key in the same shape
(ADR 0067), and every `window.formbricks` method, the `init` shim, `on`/`off`, the events and the
`dataLayer` push work as before.

## What lives where

SDK Core decides (which survey to show and when, setup, sync, saved data). The shell does what needs the
browser, and talks to SDK Core only through the bridge (ADR 0065):

| File                        | Does                                                                       |
| --------------------------- | -------------------------------------------------------------------------- |
| `src/index.ts`              | Claims `window.formbricks` (`lib/global.ts`) and starts the shell          |
| `src/shell.ts`              | The `window.formbricks` methods, and the messages to and from SDK Core     |
| `src/lib/global.ts`         | Who owns `window.formbricks` when both scripts load on one page (ADR 0067) |
| `src/lib/storage.ts`        | The `formbricks-js` key                                                    |
| `src/lib/http.ts`           | The requests SDK Core asks for                                             |
| `src/lib/renderer.ts`       | The survey renderer script, its prefetch, the nonce and the live region    |
| `src/lib/survey-display.ts` | `survey.show` / `close` / `update`, and the renderer's callbacks           |
| `src/lib/events.ts`         | `on()` / `off()`, the `dataLayer` push, the debug event buffer             |
| `src/lib/page.ts`           | Debug mode, preferred languages, SPA navigation                            |
| `src/lib/logger.ts`         | Console output                                                             |

Commands only the web shell sends (the page URL for page-view actions) live in SDK Core's
`src/web/commands.ts`.

## Tests

`pnpm test` runs the shell on jsdom pages with the real SDK Core web build inside, and
`src/both-scripts.test.ts` runs the real built file beside the old JS Core's: both load orders, and the
saved data going old → web shell → old.

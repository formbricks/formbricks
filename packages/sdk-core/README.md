# @formbricks/sdk-core

SDK Core: the targeting logic every Formbricks SDK runs (which survey to show and when, setup, sync, the
update queue and the saved data). It was split from the old JS Core (`packages/js-core`), which stays as it
is until 7.0. Terms are in `GLOSSARY.md` under "SDKs".

## Two builds

`pnpm build` builds both from one code base:

| File                   | For                                                        | Holds                                                                  |
| ---------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| `dist/mobile.umd.cjs`  | mobile shells (downloaded, and bundled in each SDK)        | the shared logic plus `src/mobile/`; the global is `formbricksSdkCore` |
| `dist/web.js` (+ d.ts) | the web shell, which bundles it into `/js/sdk/web.umd.cjs` | the shared logic plus the web-only rules from `src/web/`               |

`pnpm build` also builds `dist/conformance.umd.cjs`, the conformance script: a fake SDK Core every
mobile shell runs in its tests, with the same global and baseline as the mobile file. How a shell's test
harness drives it is in `src/conformance/README.md`.

Web-only rules (show conditions, no-code actions, visit rules, creatives, the web renderer's extra props)
plug into shared code through the hooks in `src/lib/common/extensions.ts`. Only `src/web.ts` registers
them, so the mobile file never contains them. `src/mobile.ts` registers what only apps need, from `src/mobile/`.
Shared code never imports from either folder. The messages only
the web shell and the web build exchange (page facts, the visit, creatives, the web storage keys) are in
`src/web/messages.ts`; they may change in any PR, since both ship in one file.

## The bridge

A shell talks to SDK Core only through JSON strings. The types are in `src/bridge/types.ts`; the rules are
ADR 0070 (add-only, gated by features).

```js
const core = formbricksSdkCore.createSdkCore({ send: (json) => shell.handle(JSON.parse(json)) });
core.receive(
  JSON.stringify({
    type: "start",
    protocol: 1,
    features: [],
    platform: "ios",
    sdkVersion: "2.4.0",
    saved: storage.read(),
    logLevel: "info",
    debug: false,
  })
);
// → { type: "ready", protocol: 1, coreVersion: "1.0.0" }
core.receive(JSON.stringify({ type: "command", id: "1", name: "setup", args: { workspaceId, appUrl } }));
// → http.request, storage.save, …, then { type: "command.result", id: "1", ok: true }
```

Optional messages, each sent only to a shell that lists its feature in `start.features`:

- `memory` → `memory.save`: what SDK Core keeps in memory only (the Embedded Data bag). The shell keeps the
  last `value` in memory, never on disk, and passes it as `start.memory` to the next copy it starts in this
  app run (a new engine, a remounted widget).

A shell calls `receive` from one serial thread and answers on a later turn, never from inside `send`.
It provides only `setTimeout` and `clearTimeout`; SDK Core assumes nothing else past the JS language
(the runtime baseline). One SDK Core per JS realm.

## Rules the checks hold

- **Runtime baseline.** `no-restricted-globals` in `oxlint.config.ts` flags `window`, `URL`, `fetch`,
  `console`, `setInterval`, `crypto`, `eval` and the rest in `src/`. `src/mobile.boundary.test.ts` runs the
  built mobile file in a bare `vm` context through `start → ready → setup → track`, fails if a web-only part
  is in its bundle, and fails if either file contains `eval(` or `new Function(`.
- **Versions.** The package's `version` is SDK Core's own semver: patch = a fix, minor = a new optional
  message or feature, major = a protocol bump. `mobile-build.json` records the mobile file's
  `{ version, sha256 }`, and the boundary test fails when the file changes without it. After a change,
  record the new file. Bump the version once per release, not with every change:

  ```sh
  pnpm --filter @formbricks/sdk-core build && pnpm --filter @formbricks/sdk-core record-mobile-build
  ```

- **Tests drive the bridge only.** Every test goes through `src/tests/harness.ts`, a fake shell: messages
  in through `receive`, messages out through `send`, never SDK Core's internals.

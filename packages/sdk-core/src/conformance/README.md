# Conformance script

A fake SDK Core that every mobile shell runs in its real engine, to prove it follows the bridge contract
(spec section 3, ADR 0070). It speaks the real bridge (`receive` / `send`) but, instead of targeting
surveys, it runs scripted checks against the shell and reports one pass or fail per check. A shell bug
then shows up as a failing check, not as different surveys.

The code is `src/conformance/`; the protocol constants (codes, paths, timings, check names) are in
`protocol.ts`. `conformance.test.ts` runs it against `src/tests/conformance-shell.ts`, a reference
shell, and against broken copies of it. `src/tests/conformance-suite.ts` is a complete harness: copy its
steps.

## The file

```sh
pnpm --filter @formbricks/sdk-core build   # → packages/sdk-core/dist/conformance.umd.cjs
```

- Same shape as the mobile build: a UMD file that sets the global `formbricksSdkCore`, with
  `createSdkCore(host)` returning `{ receive }`. Load it exactly where your shell loads the mobile file,
  in the same engine (JavaScriptCore on iOS, the hidden WebView on Android and Flutter, the 0×0 WebView
  on React Native). Like the mobile file it uses only the runtime baseline.
- `ready.coreVersion` ends in `-conformance`, and `ready.protocol` is 1.
- Each SDK repo commits a copy of the file for its tests and refreshes it when the bridge gains
  something. Don't ship it in the SDK.

Run your shell with the fake as its only copy: no download, no bundled fallback. Turn the shell's
logging up to its most verbose setting, because the results come as `log` lines.

## Results

Every result goes out twice: as a `log` and as an `event` named `formbricks_conformance` (Android, React
Native and Flutter drop events, so read the logs there). The log message is the prefix
`[formbricks-conformance] ` followed by one JSON record. Pass lines are `info`, fail lines `error`.

```json
{ "kind": "check", "run": "main", "check": "http.otherOrigin", "ok": false,
  "message": "A request to http://localhost:3000 must get {error: \"network\"} …", "details": { … } }
{ "kind": "run", "run": "main", "ok": false, "passed": ["baseline.timers", …], "failed": ["http.otherOrigin"] }
```

A run ends with its `run` record. The harness asserts that every check in the table below arrived with
`ok: true`. A check that never arrives counts as failed (a shell that hangs or crashes sends nothing).

## What the harness provides

**A test server**, at the `appUrl` the harness passes to `setup`. A stub transport works as well as a
real server, as long as the shell's own HTTP client runs. It answers:

| Request                   | Answer                                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /conformance/config` | `200`, body `{"otherOrigin": "<origin>"}`: a second origin the server also answers on                       |
| `POST /conformance/echo`  | `201`, the request body unchanged, and a header `X-Conformance` set to the request's `x-conformance` header |
| anything else             | `404`                                                                                                       |

`otherOrigin` must really reach the server (on a local server, `http://localhost:<port>` when `appUrl`
is `http://127.0.0.1:<port>`; a stub transport answers every origin). A shell without the origin check
then gets a real `201`, and the check fails; an unreachable origin would hide that.

**Restarts**: start the shell again in a fresh engine with the same storage. **Clearing storage**:
empty the shell's one storage key, as on a fresh install.

## Runs

The harness drives the fake through the shell's public API. `track(code)` starts a run; the fake
answers the call once that run reported. Do the runs in this order, one at a time:

| #   | Before the run       | The harness calls                                                                                                                                | Checks                                                                                                                                                                     |
| --- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | clear storage, start | `setup({appUrl, workspaceId})`, then `track("conformance:main")`                                                                                 | `baseline.timers`, `baseline.globals`, `start.preferredLanguages`, `http.roundTrip`, `http.status`, `http.otherOrigin`, `messages.unknown`, `survey.oneEnd`, `survey.busy` |
| 2   | restart              | `track("conformance:restart")`                                                                                                                   | `storage.order`, `storage.saved`                                                                                                                                           |
| 3   | restart              | `track("conformance:removed")`                                                                                                                   | `storage.removed`                                                                                                                                                          |
| 4   | clear storage        | `track("conformance:arm:queue")` (in run 3's shell)                                                                                              | —                                                                                                                                                                          |
| 5   | restart              | right away, before `ready`: `setup({appUrl, workspaceId})`, then `track("conformance:queue:1")` … `track("conformance:queue:105")`, nothing else | `queue.order`                                                                                                                                                              |
| 6   | clear storage, start | `track("conformance:arm:protocol-mismatch")`                                                                                                     | —                                                                                                                                                                          |
| 7   | restart              | any call, for example `track("conformance:after-mismatch")`                                                                                      | `protocol.mismatch` (harness)                                                                                                                                              |
| 8   | clear storage, start | `track("conformance:arm:never-ready")`                                                                                                           | —                                                                                                                                                                          |
| 9   | restart              | a few calls, for example three `track`s                                                                                                          | `queue.notSetup` (harness)                                                                                                                                                 |
|     | clear storage        |                                                                                                                                                  |                                                                                                                                                                            |

`arm` codes save a marker, so the next start behaves as that mode: storage is the only thing that
reaches SDK Core before `ready`. Clear storage before arming, so a leftover marker never decides a run.

## The checks

| Check                      | Passes when                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `baseline.timers`          | `setTimeout` runs callbacks on a later turn, in delay order, and `clearTimeout` cancels.                                                                                                                                                                                                                                             |
| `baseline.globals`         | A bare engine has nothing past the JS language plus the two timers: no `console`, `fetch`, `URL`, `crypto`, `setInterval`, `window` and the rest. On iOS the engine must be bare. In a WebView the browser's globals come with the engine, so the check only lists them; the page's CSP `default-src 'none'` is the shell's own job. |
| `start.preferredLanguages` | `start` leaves `preferredLanguages` out, or sends a non-empty array of non-empty strings that `Intl.getCanonicalLocales` accepts, with no tag twice (`en-us` and `en-US` count as the same). Run the shell on a device with more than one language to check a real list.                                                             |
| `http.roundTrip`           | The echo comes back: status `201`, the request header arrived, every header name is lower-case, and the body is the raw text, unchanged (quotes, a backslash, a newline, U+2028, an emoji).                                                                                                                                          |
| `http.status`              | A `404` comes back as `status: 404`, not as `error: "network"`.                                                                                                                                                                                                                                                                      |
| `http.otherOrigin`         | A request to `otherOrigin` gets `{error: "network"}`: the shell answers only `appUrl`'s origin.                                                                                                                                                                                                                                      |
| `messages.unknown`         | After an unknown message type, an answer for an id the shell never sent, and known messages with unknown fields, an `http.request` with an unknown field still works.                                                                                                                                                                |
| `survey.oneEnd`            | Every show ends with exactly one `survey.closed` or `survey.failed`, also when the renderer failed before `survey.close` arrived, and the shell ends no show it was never sent.                                                                                                                                                      |
| `survey.busy`              | A second `survey.show` while one is open gets `survey.failed {reason: "busy"}`, and a show after the first one ended isn't busy.                                                                                                                                                                                                     |
| `storage.order`            | Run 1 sends, in one turn, save 1, remove, save 2, save 3. The next start's `saved` is save 3.                                                                                                                                                                                                                                        |
| `storage.saved`            | That `saved` is exactly what was sent (32 KB, with the same awkward characters).                                                                                                                                                                                                                                                     |
| `storage.removed`          | Run 2 ends with a save and then a remove. The next start's `saved` is `null`.                                                                                                                                                                                                                                                        |
| `queue.order`              | Of the 106 calls made before `ready`, 100 arrive, in order: the `setup`, which is never dropped, then the newest 99 tracks, `conformance:queue:7` … `conformance:queue:105`. (The shell should also log a warning per dropped call; assert that yourself if you like.)                                                               |
| `protocol.mismatch`        | **Harness.** The armed copy answers `ready {protocol: 2}`. The shell refuses it, so the call ends with the SDK's not-set-up error. If a call reaches the copy anyway, the fake also reports this check as failed.                                                                                                                    |
| `queue.notSetup`           | **Harness.** The armed copy never sends `ready`. Every call ends with the SDK's not-set-up error within 11 s (the shell gives up after 10 s).                                                                                                                                                                                        |

The fake waits generously (`TIMING` in `protocol.ts`): 10 s for an HTTP answer or a show's end, 1 s
before it asks the shell to close a show, and 1 s after an end to catch a second one. Run 1 takes about
6 s against a correct shell. The fake ignores `start.logLevel` for its result lines.

## Shows

Run 1 sends `survey.show` with real-looking `props` (an empty survey, the `setup` `appUrl`). The shell
needn't render it: a renderer that fails to load answers `survey.failed`, which is fine. The fake sends
shows 1 and 2 in one turn, asks the shell to close show 1 after 1 s with `survey.close`, then sends and
closes show 3. Any outcome with one end per show passes; a UI test may also tap the close button.

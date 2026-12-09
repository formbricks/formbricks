# Mobile shells download SDK Core, checked against the server's SHA-256, with a bundled copy as fallback

A fix to targeting reaches mobile users only after we release an SDK, the customer ships an app update and the user installs it, which takes months. So the iOS, Android, React Native and Flutter shells download SDK Core from the customer's own Formbricks server, and keep a bundled copy in each SDK release as the fallback (ENG-7624). The server serves a manifest at `/js/sdk/mobile.json`, `{ copies: [{ protocol, version, sha256, url }] }`, cached for 60 s, and the file at `/js/sdk/mobile-<first 12 hex chars of the SHA-256>.umd.cjs`, under the 30-day `/js/*` cache because the content hash makes each file its own URL. The hash is in the file name, not a query, so a server that doesn't have the file yet (an old pod mid-deploy, or before the deploy) answers 404 instead of its old bytes, and Next.js sends 404s with `no-store`, so no CDN keeps one. Both are written by the SDK Core build from the built bytes, so the hash always matches what is served and no request can change either. A shell runs a downloaded copy only when its bytes match the manifest's SHA-256, its protocol matches the shell's and it came from the shell's `appUrl`; anything else, and any failure within 10 s, runs the bundled copy.

**Engines.** iOS runs SDK Core in JavaScriptCore. Android and Flutter run it in a hidden WebView, and React Native in a 0×0 WebView inside `<Formbricks />`, for both the bundled and the downloaded copy. The hidden page is blank with the CSP `default-src 'none'`, and the shell injects SDK Core into it, so a copy reaches nothing but the bridge: no network, no storage and none of the app's globals. The shell answers `http.request` only for `appUrl`'s origin.

**Trust boundary.** The file and its hash both come from the customer's own server over TLS. The check catches cut-off downloads, stale or mixed CDN copies, half-finished deploys and corrupted files. It does not protect against a fully compromised server: that would need code signing, and self-hosting has no global signing key. The survey renderer, which every SDK already downloads from the same server, has the same boundary today.

## Considered Options

- **Bundle SDK Core in each release only.** Rejected: it keeps the months-long path for every targeting fix, which is the problem SDK Core exists to solve.
- **Keep native targeting code as the fallback.** Rejected: it is the code that drifted across five SDKs. If the engine itself fails, the shell shows no surveys and the app carries on.
- **Run the copy with Hermes `eval` on React Native.** Rejected: it can't be sandboxed, so a copy would see `fetch`, `NativeModules` and the app's globals.
- **Sign SDK Core with a Formbricks key.** Rejected for Part 1: a self-hosted server builds its own file, so there is no single key to sign it with.
- **Put the update check inside SDK Core.** Rejected: SDK Core can't vouch for itself, and a bug in its own update code would block its own fix. The loader is a small module in each shell.

## Consequences

- The manifest's `url` is relative to the manifest, so it works under any host and `BASE_PATH`, and always points at the server the manifest came from. Shells resolve it against the manifest's URL.
- A server from before 6.3 has no manifest and answers 404, so the shell runs its bundled copy and no SDK needs a newer server. A 404 also deletes a stored copy; network errors and 5xx delete nothing.
- There is no "is it newer?" check: a rollback is the manifest naming an older copy. A stored copy that throws during `start`, sends no `ready` within 10 s or reports another protocol is stopped, deleted and its hash never downloaded again.
- CI fails when the mobile file changes without a new record in `packages/sdk-core/mobile-build.json` (the version itself is bumped once per release), and the deployment check downloads the file the manifest names and checks its hash.
- No opt-out in Part 1. If an app review ever objects, a "bundled copy only" setting is a small shell change, because the bundled copy already exists.

# Two web scripts until 7.0, sharing one storage key

The new web shell, with SDK Core inside, is served at a new URL, `/js/sdk/web.umd.cjs`, beside the old JS Core's `/js/formbricks.umd.cjs`, which stays untouched until 7.0 (ENG-7621). A site switches by changing one URL, and switches back the same way; there is no server-side switch. Both scripts read and write the same `formbricks-js` key in the same shape, and saved data only gains optional fields, so switching either way loses no user, display or response. At 7.0 the old URL serves the web shell and the old JS Core is deleted, which is why the key never changes.

## Considered Options

- **Replace `/js/formbricks.umd.cjs` in place.** Rejected: every site would move on one deploy with no way back but a server rollback, and the old file is cached at the CDN for 30 days, so sites would run a mix of both for a month anyway.
- **A new storage key for the web shell, migrated once.** Rejected: switching back would lose everything saved since the switch, and both keys would have to be read until 7.0.
- **The first script to load wins.** Rejected (2 Dec): when the web shell loads first, the old script's assignment would replace it, so the web shell could never win. The rule below lets it win whenever it can.

## Consequences

- When both scripts load on one page, two copies never run together. If the web shell runs first, it makes `window.formbricks` a property whose setter ignores later writes and warns, so the old script's methods are never reached. If the old JS Core runs first, it may already be set up and running, so the web shell warns and does nothing. `@formbricks/js` never assigns `window.formbricks` itself, so the lock never hides it.
- The old JS Core parses saved data without checks and keeps fields it doesn't know; SDK Core keeps them too (ADR 0069). A field either script adds must be optional for the other.
- The web shell saves the workspace without the server's Old SDK filter, so it writes `workspace.expiresAt` as long past and keeps the real expiry in `workspace.webShellExpiresAt`, which only it reads: the old JS Core always refetches (filtered) instead of reusing it, and the web shell takes the old JS Core's expiry once that has refreshed and saved.
- Until 7.0 every web fix lands in SDK Core and the web shell; whether it also lands in the old JS Core is decided per bug. The SDK Playwright specs run against both URLs.
- `packages/web-shell/src/both-scripts.test.ts` runs the two real files together: both load orders, and the saved data going old → web shell → old.

# The bridge between SDK Core and mobile shells is add-only, gated by features

SDK Core, the one TypeScript package with all targeting logic, talks to each SDK's shell through a small set of JSON messages: the shell calls `sdkCore.receive(json)` and SDK Core calls `host.send(json)` (ENG-7623). A mobile shell ships inside a customer's app and stays there for years, while the server can hand it a newer SDK Core at any time, so the bridge only grows by adding. A new message is optional: the shell names the ones it understands in `start.features`, and SDK Core never sends one the shell didn't list. New fields are always optional. Both sides ignore messages and fields they don't know, and an unknown command is answered with the `unsupported` error. `protocol` changes only with an SDK Core major, and a shell refuses a copy whose protocol differs from its own. The web build ships in one file with the web shell, so the calls between those two may change in any PR.

## Considered Options

- **Version every message, and have SDK Core speak each old version.** Rejected: SDK Core would carry every old shape forever, and a shell still couldn't tell which messages a copy sends.
- **Version-number checks (`sdkVersion >= x`) instead of features.** Rejected: a version says nothing about which messages a shell understands across five SDKs with their own release numbers.
- **A breaking change whenever it is convenient, with a protocol bump.** Rejected: every shell already in an app would fall back to its bundled copy until the customer ships an update, so a bump is kept for a real major.

## Consequences

- Saved data is add-only too: SDK Core keeps every field it doesn't know when it saves, so a bundled older copy never deletes what a downloaded newer one wrote (ENG-7625).
- A newer copy keeps user-scoped data under `user`: unknown fields there stay only while the `userId` does, so logout and a user switch drop them.
- `PROTOCOL_1_MESSAGES` in `packages/sdk-core/src/bridge/types.ts` is frozen. A new message goes in `OPTIONAL_MESSAGES` under its feature, and the bridge tests fail if one reaches a shell that listed no features.
- Every 1.x SDK Core supports every 1.x shell. If a major is ever needed, the server offers the newest copy of each protocol until no app uses the old one.

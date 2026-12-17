# Pop-ups travel in their own fields, and a script skips what it does not know

Pop-ups reach the website in a new field of the Targeting list, `data.popups`, and creatives that open a Pop-up in a second new field, `data.popupOpeners`. Neither is ever put in `data.creatives`, and `/environment` carries neither, so only the web shell with SDK Core draws them; the Old JS Core (ADR 0072) never sees them. The cause is a fallback in the shared drawing code: `resolve` and `render` in `@formbricks/creatives` treated every creative that was not a Feedback button as a Banner, so a script copy that did not know `popup` would have drawn a Pop-up as a Banner, and a Banner whose Destination it did not know as one with a dead button. That fallback is removed in the same change: both scripts now skip a creative whose type they do not know and a creative whose Destination kind they do not know, and the web shell skips a Pop-up holding a content item or Section background it does not know (`getPopupView`), whole, never drawn in part.

## Considered Options

- **Pop-ups in `data.creatives`, drawn by both scripts.** Rejected: script copies released before this change, in browser caches and behind self-hosted servers that lag, keep the Banner fallback, and the Old JS Core would need the Pop-up's show rules, survey slot and embedded survey built a second time for a script that goes away with 7.0.
- **Pop-ups in `data.creatives` behind a version check on the request.** Rejected: the list is cached per workspace, not per script version, and the Old JS Core sends nothing to check.
- **Draw what is known and leave out an unknown content item.** Rejected: a Pop-up missing its Survey or its consent text is worse than no Pop-up, and nobody would see the gap in the editor.

## Consequences

- A site on the Old JS Core shows no Pop-up and no creative that opens one. The docs say which release's script is needed.
- From the release that ships the skip rule, a new creative type can be added to `data.creatives` without a new field: older copies of that release onward ignore it. The two Pop-up fields stay as they are.
- The Old JS Core bundles the shared package, so it gets the skip rule too, but it must not import the Pop-up's drawing code; its size test guards that.
- A survey a Pop-up holds is always part of the Targeting list's surveys, beyond the list's cap and without a trigger, as surveys opened by creatives already are.
- Each skip case has a test that feeds the unknown value, so the fallback cannot come back unnoticed.

# A Pop-up's survey sits in the page and shows through a slot

A Pop-up draws its frame and content in a Shadow DOM, as every creative does (ADR 0005), but the survey it holds is mounted in the page's own DOM, as a child of the Pop-up's host element, and shown at the Survey item's place through a `<slot>`. The survey renderer gets an explicit `embedded` option on its inline mode (no card frame, no close button, no auto-close, no stacked cards) and a look passed by the caller that wins over the survey's own, so the questions wear the Pop-up's brand kit. The reason is the survey's CSS: it is written into the document, scoped by `#fbjs`, and one theme block is shared by every survey on the page, so a survey mounted inside a shadow root gets no styles at all.

## Considered Options

- **The whole Pop-up outside the Shadow DOM.** Rejected: the customer's page CSS would reach the frame, the image, the headline and the text, and Pop-up custom CSS would reach the page. ADR 0005 chose the Shadow DOM to stop exactly that.
- **Teach the survey renderer to write its styles into a shadow root.** Rejected for now: every style the renderer and its question types inject would need a second target, for one caller, and the editor preview and the link survey page would have to keep working unchanged.
- **An iframe for the survey.** Rejected: its height has to be synced from inside, dropdowns and date pickers cannot leave its box, and the survey would no longer share the page's SDK state.
- **Reuse the cardless arrangement built for link surveys.** Rejected: it is a survey setting an author can change, and it keeps parts a Pop-up must not show. An explicit option the caller sets cannot be switched off by a survey.

## Consequences

- The Pop-up's CSS and custom CSS cannot reach the questions, and the survey's theme cannot reach the frame. The customer's page CSS can reach the survey, as it reaches a website survey today, but not the frame and content.
- Keeping focus inside a modal Pop-up has to walk two trees: the shadow tree and the slotted survey. It has its own test.
- A dropdown or date picker of the survey can be clipped when the Pop-up scrolls inside.
- One survey theme is on a page at a time, so a Pop-up with a survey and another survey cannot be open together. A Pop-up therefore takes the single survey slot, with or without a survey.
- Survey-level styling never applies inside a Pop-up: the caller-passed look replaces `resolvedStyling` and the kit's CSS, the rule respondent emails already follow (ADR 0099).
- The editor preview builds the same host, shadow root and slot, so it cannot drift from the site.

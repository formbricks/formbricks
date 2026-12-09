---
status: superseded by ADR-0090
---

# A continued invite finds its place by replaying the survey's logic in the browser

A response stores answers. It does not store the block the respondent stopped on, the path they took to it, or the Back history. The decision of where a respondent goes next lives in the survey runtime, in one function that reads nothing from the page; the server runs no survey logic. So when an invite is continued in the browser that started it (ADR 0073), the server sends what it stored and the runtime works out the rest.

The call that opens the invite returns, beside the survey, the response's ID, its answers to questions, the time spent per question and its language. It does not return the response's Embedded Data, which reaches the browser only under ADR 0095, so the earlier answers can't become a way around that rule. It returns no position and none of the Embedded Data that Set value computed.

The runtime takes this in one new optional prop. Before the first block is drawn it replays the survey from the start over the stored answers, with the function the Next button uses, and stops at the first block on the path that was never submitted: one for which the response has neither an answer nor a recorded time for any of its questions. An optional question the respondent skipped therefore isn't asked again. The replay rebuilds the Back history, the Embedded Data that Set value computes (from its starting values, so nothing is counted twice), the pre-selected answers and the record of what was not shown. The survey opens directly on that block, without the welcome card, and never advances visibly through answered blocks.

The replay runs on the survey as it is now. The answer to a removed question is ignored and stays on the response. A new question on the path is where the survey continues. An answer that no longer fits its question, because its type changed or its option is gone, counts as not given. The survey continues in the language the response was started in, even when the link names another: choice answers are stored as that language's labels. Uploaded files are shown by name and can be kept or replaced. A booked meeting counts as answered, but going Back to it shows the booking widget again, because the booking itself can't be displayed.

After that the survey behaves as if the respondent had never left. Back walks the replayed path and a changed answer is saved like any other. Two devices don't sync: the last save per question wins (ADR 0094), and when one completes the response, the other's next save shows the existing "could not be submitted" error. The time per question is restored, so a revisited question adds to its time, and the response's duration stays the sum of those times: the time actively spent, without the pause between visits. An unfinished invite holds no place under a response limit, and the call that opens it checks no quota; the next save decides, as for a respondent who never left the page.

Invite links ignore `?offlineSupport=true`. That store keeps one progress entry per survey per browser, so two invites of one survey would share it; its queue of unsent answers would have to keep the invite's token in storage that scripts can read; and the browser's copy and the server's could disagree.

## Considered Options

- **Storing the position on the response with every save**: the runtime would have to send it, a survey edited between the visits makes it stale, and the Back history and the computed Embedded Data would still have to be rebuilt.
- **Storing the runtime's whole progress on the server**, the shape offline support keeps in the browser: a second copy of the answers in a format only the runtime understands, stale as soon as the survey changes.
- **The server replays the logic and sends the position**: two implementations of the same rules that have to stay in step, and the Back history still has to reach the browser.
- **Stopping at the first question without an answer**: asks every skipped optional question again.
- **Advancing through the answered blocks on screen**, as a prefilled link with `skipPrefilled` does: the respondent watches the survey slide through every block at each reload, and each step would save again.
- **The existing prefill and start-at props**: prefill reaches the first block only, and there is no history to go Back through.
- **Making offline support work on invite links**: its progress and its queue would have to be kept per invite, the token stored with them, and a rule added for which copy wins. It can follow later without changing what is built now.

## Consequences

- The survey runtime gains one optional prop that only invite links pass. It is an addition, which is all the runtime may take until 7.0, and its shape is then fixed until 7.0 too.
- Continuing uses the same function as the Next button, so a change to block flow applies to both without further work.
- A survey edited between the visits can put the respondent on an earlier block than the one they stopped on.
- The call that opens an invite answers differently for a browser with the key and for one without.
- Answering an invite while offline is not possible.

# An unfinished invite is continued by whoever opens its link

An unfinished survey invite is continued when its link is opened again: the survey opens on the block where the response stopped, with the earlier answers shown. This holds in any browser and on any device. The invite's token is all the server asks for, to read the earlier answers as to write (ADR 0071). No survey link did this before: a personal link and a single-use link reopen the same response, but the browser learns only the response's ID and starts empty at the first question. This replaces ADRs 0073 and 0074.

Links travel. They are forwarded, sit in shared mailboxes, and are kept in the response's `meta.url`. So whoever holds the link of an unfinished invite sees the answers typed so far and can change them. That is accepted. The emailed personal links of Qualtrics, SurveyMonkey and Alchemer work this way, and a respondent expects a link from their mail to continue on the phone as on the laptop. Showing the answers only to the browser that gave them (ADR 0073) needed a cookie, a column on the invite, a notice and a second behaviour, and the respondent would have met that second behaviour often: a link opened in a mail app's built-in browser and later in the phone's own browser counts as two browsers.

It holds for every invite. There is no setting on the survey or on the invite, and personal links and single-use links keep starting empty. The invite page sets no cookie and keeps nothing in the browser, so an invite link shown in an iframe on another site continues like anywhere else.

**What the server sends.** The call that opens the invite (ADR 0070) returns, beside the survey, the response's ID, its answers to questions, the time spent per question and its language. It does not return the response's Embedded Data, which reaches the browser only under ADR 0072, so the earlier answers can't become a way around that rule. It returns no position and none of the Embedded Data that Set value computed. An uploaded file is shown by its name. The file itself can't be opened with the link: a download needs a signed-in member or an API key.

**How the survey finds its place.** A response stores answers. It does not store the block the respondent stopped on, the path they took to it, or the Back history. The decision of where a respondent goes next lives in the survey runtime, in one function that reads nothing from the page, and the server runs no survey logic. So the runtime takes the stored answers in one new optional prop. Before the first block is drawn it replays the survey from the start over them, with the function the Next button uses, and stops at the first block on the path that was never submitted: one for which the response has neither an answer nor a recorded time for any of its questions. An optional question the respondent skipped therefore isn't asked again. The replay rebuilds the Back history, the Embedded Data that Set value computes (from its starting values, so nothing is counted twice), the pre-selected answers and the record of what was not shown. The survey opens directly on that block, without the welcome card and without a notice, and never advances visibly through answered blocks.

The replay runs on the survey as it is now. The answer to a removed question is ignored and stays on the response. A new question on the path is where the survey continues. An answer that no longer fits its question, because its type changed or its option is gone, counts as not given. The survey continues in the language the response was started in, even when the link names another: choice answers are stored as that language's labels. An uploaded file can be kept or replaced. A booked meeting counts as answered, but going Back to it shows the booking widget again, because the booking itself can't be displayed.

After that the survey behaves as if the respondent had never left. Back walks the replayed path and a changed answer is saved like any other. Two browsers that have the same invite open don't sync: each shows the answers as they were when it loaded, the last save per question wins (ADR 0071), and a reload shows what the other one saved. When one completes the response, the other's next save shows the existing "could not be submitted" error. The time per question is restored, so a revisited question adds to its time, and the response's duration stays the sum of those times: the time actively spent, without the pause between visits. An unfinished invite holds no place under a response limit, and the call that opens it checks no quota; the next save decides, as for a respondent who never left the page.

Invite links ignore `?offlineSupport=true`. That store keeps one progress entry per survey per browser, so two invites of one survey would share it; its queue of unsent answers would have to keep the invite's token in storage that scripts can read; and the browser's copy and the server's could disagree about where the response stands.

## Considered Options

- **Only the browser that started the response is shown the earlier answers** (ADR 0073), by a key in an HttpOnly cookie whose hash sits on the invite, with every other browser starting empty under a notice: nobody but that browser reads the answers, but it is the first cookie a link survey sets, an invite embedded in another site never continues, and a respondent who changes browser or device starts over.
- **A code sent by email when a new browser opens the link**: an invite stores no address and Formbricks sends nothing for it, so only invites whose contact has an email could use it.
- **A setting that turns continuing off**, on the survey or on each invite: a second behaviour to build, test and document. It can be added later without changing what is stored.
- **Holding back typed text and file names**: logic and recall are evaluated in the browser from the earlier answers, so those questions would have to be asked again.
- **A notice that the survey was started earlier**: a new text for what the filled-in answers already show.
- **Continuing personal links and single-use links the same way**: it changes what links that customers already sent reveal to their holders, and those pages carry the survey themselves, so any fetch of the link would receive the answers.
- **Storing the position on the response with every save**: the runtime would have to send it, a survey edited between the visits makes it stale, and the Back history and the computed Embedded Data would still have to be rebuilt.
- **Storing the runtime's whole progress on the server**, the shape offline support keeps in the browser: a second copy of the answers in a format only the runtime understands, stale as soon as the survey changes.
- **The server replays the logic and sends the position**: two implementations of the same rules that have to stay in step, and the Back history still has to reach the browser.
- **Stopping at the first question without an answer**: asks every skipped optional question again.
- **Advancing through the answered blocks on screen**, as a prefilled link with `skipPrefilled` does: the respondent watches the survey slide through every block at each reload, and each step would save again.
- **The existing prefill and start-at props**: prefill reaches the first block only, and there is no history to go Back through.
- **Making offline support work on invite links**: its progress and its queue would have to be kept per invite, the token stored with them, and a rule added for which copy wins. It can follow later without changing what is built now.

## Consequences

- Whoever holds the link of an unfinished invite reads the answers given so far and can change them, until the response is completed or the link stops opening. The documentation says so on the page about invite links, where the API reference describes `link`, and on the Create invite step's page.
- A link now reads as well as writes. That is one more reason it is returned only to callers who can write (ADR 0077) and never stored by a run (ADR 0081).
- A mail scanner that runs the page like a browser receives the earlier answers with the survey, as it receives the invite's Embedded Data (ADR 0070).
- An unfinished response keeps its link in `meta.url` (ADR 0091), so its exports and webhook payloads carry a link that shows the answers they already hold.
- A link survey still sets no cookie, and the invite gains no column for continuing.
- The survey runtime gains one optional prop that only invite links pass. It is an addition, which is all the runtime may take until 7.0, and its shape is then fixed until 7.0 too.
- Continuing uses the same function as the Next button, so a change to block flow applies to both without further work.
- A survey edited between the visits can put the respondent on an earlier block than the one they stopped on.
- Answering an invite while offline is not possible.
- Limiting who is shown the earlier answers, by a setting or by a check per browser, can be added later without changing what is stored.

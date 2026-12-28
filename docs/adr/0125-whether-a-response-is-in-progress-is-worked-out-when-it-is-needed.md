---
status: proposed
---

# Whether a response is in progress is worked out when it is needed

No response is ever marked as expired. The server stores when the respondent last answered (`lastAnsweredAt`) and works out the rest when someone comes back: the response is unfinished, Finish later is on, the survey and its distribution are open, and the last answer is younger than the setting allows. When it isn't, the respondent starts fresh and the response simply stays what it already was, a partial response. `updatedAt` can't be used, because it also moves when a teammate edits the response.

The setting that counts is the one at that moment. Switching Finish later off ends it for everyone at once, and a shorter time applies to people who left earlier. The key in the browser ends at the same time as the setting says. A longer time reaches that key only when the browser comes back before the old end, because nothing can change it while the respondent is away.

"When the browser closes" also ends 24 hours after the last answer. Some browsers restore their last session with its cookies, and the shortest choice must not outlast the next one.

It follows that a response in progress survives a closed survey: once the survey is open again, it can be continued if there is time left. The user stories say the opposite. That rule is older than the time limit, and keeping it would need a mark on the survey for every reopening, while an accidental close would end everyone's progress. The same goes for a paused distribution.

## Considered Options

- **A background job that closes responses when their time runs out**: one more job that writes to many rows, for a state nobody sees.
- **Storing the end time on the response**: a change of the setting would have to rewrite every response in progress.
- **Keeping every browser key for a month, whatever the setting says**: a longer time would reach everyone, but a creator who picks 24 hours for privacy would still leave a key for a month.

## Consequences

- Someone who still has the page open can finish after the time ran out, as today.
- Someone who keeps answering stays in progress longer than the set time in total, since each answer starts it again.

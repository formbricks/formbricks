---
status: partly superseded by ADR-0115 (status column)
---

# An invite's status is read from its timestamps

A survey invite has no status column. Its status is read from `completedAt`, `revokedAt`, `expiresAt`, `startedAt` and `openedAt`, and when several are set the first of Completed, Revoked, Expired, Started, Opened and Created is the status. The status answers one question: does this link open right now, and if not, why.

Completed and Revoked are final. A completed invite stays Completed when its expiry passes, and revoking it is refused, because its link is already dead and "how many were answered" must not depend on later clean-up calls. Revoke works on every other status, changes nothing on an invite that is already revoked, and can't be undone. Expired is not final: the API can move the expiry later, earlier (not into the past) or remove it until the invite is completed or revoked, and an expired invite whose expiry moves later is Created, Opened or Started again.

Expiry and revoke stop a respondent at different points. Expiry is checked when the link is opened and when the response is created, but not when an existing response is updated, so a respondent who is already answering can finish from the page they have open; opening the link again shows the expired screen. Until they finish, that invite reads Expired, not Started. Revoke is checked on every write, so the next submit of a respondent halfway through is refused. The unfinished response stays either way.

The invite's Embedded Data can be changed while the invite was never opened and is not revoked. An expired invite that was never opened stays editable, so one call can correct a value and move the expiry.

`startedAt` and `completedAt` are copies of facts about the response, kept so that lists and counts never join. The server writes them in the same database transaction that creates the response and that marks it finished, and sets `openedAt` there too if it is still empty. The browser never sends them.

## Considered Options

- **A status column**: one indexed value to filter by, but a second copy of what the timestamps say, and Expired would need a job to write it when time passes.
- **Revoked before Completed**, as the first data model listed them: revoking everything for an order would turn answered invites into Revoked ones.
- **A hard cut-off at the expiry**, as closing a survey does to responses in progress: the respondent's next click fails because a clock ran out. Personal links already check their expiry only when the page loads.
- **Expiry that only limits starting**, as Qualtrics has it: a started invite could be opened again after the expiry, which needs a second time window for unfinished responses.
- **Undoing a revoke, or freeing the external reference on revoke**: no survey tool we checked has revoke for a single link, and a restore can be added later without a data change.
- **A fixed expiry**: extending the time for people who have not answered would mean a new invite, a new link and sending it again.
- **A background job that copies the timestamps**: the status would lag behind the response, and a failed job would leave it wrong.

## Consequences

- A list filtered by status is a condition over five columns, and Expired depends on the current time.
- An expired invite can turn Completed without anyone touching it, when a respondent finishes from a page that was open before the expiry. There is no limit on how long that page may stay open.
- A revoked invite keeps its external reference. The same reference on that survey returns the revoked invite, so a replacement needs a new reference.
- Three rules apply to a response in progress: closing or pausing the survey and revoking the invite stop it at the next submit, and the invite's expiry does not.
- Every place that creates a response or marks one finished also writes the invite, in the same transaction.

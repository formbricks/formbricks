# An invite and its response are deleted together

A survey invite holds its Embedded Data, its contact, its external reference and the hash of its browser key (ADR 0073). When its response is created, the server copies the Embedded Data and the contact onto the response (ADR 0071). So the same personal data sits in two rows. Invites have no screen in the app: they are reached through the API and the Create invite step. A response deleted in the app, or by a Data Retention policy, would leave that person's data on an invite that nobody using the app can see or remove.

So an invite and its response go together, whichever is deleted first.

**The response is deleted.** Its invite is deleted with it, as a whole row. This holds for every way a response goes: by hand, by API, by a Data Retention policy, by a survey reset, and for an unfinished response as for a completed one. The link then shows "link invalid", as any unknown token does (ADR 0068), and the same external reference makes a new invite. A database trigger on the responses table enforces it: after a statement deletes responses, it deletes their invites. Responses are deleted in six places in the code, in five separate implementations with no shared step, and an invite has nothing outside the database (no files, no Hub records), so the database can do the whole job.

**The invite is deleted.** Its response is deleted with it: the response's foreign key to the invite cascades. This matters in one case today. A response can belong to an invite that has a contact and have no contact itself (ADR 0071), and deleting that contact deletes the invite.

**An invite without a response** is deleted by a call of its own, `DELETE /api/v3/surveys/{surveyId}/invites/{inviteId}`, the sixth call of the invites API (ADR 0075). It works on a Created, Opened, Expired or Revoked invite that has no response, also on an archived survey. An invite that has a response answers 409 `invalid_invite_state`: the caller deletes the response, and the invite goes with it. So a response is still deleted in one way only, with its file clean-up and its audit event. The call needs write access, as revoke does (ADR 0077), is audited with the invite's ID and no values, and has an MCP tool behind the delete confirmation that other MCP deletes use.

Besides its response, two things take an invite with them, and one does not:

- **Its survey.** Deleting a survey, or the purge of an archived one, deletes its invites.
- **Its contact.** Deleting a contact deletes its invites. A contact delete is refused today when another workspace uses the contact's directory or holds responses or displays for the contact; an invite for that contact on another workspace's survey refuses it too.
- **Not its workflow.** Archiving the workflow that made an invite changes nothing. Deleting it empties the invite's `workflowId`; `source` stays `workflow`, and the link keeps working.

Nothing removes an invite by age. An unanswered invite stays until it is deleted, or its survey or its contact is.

## Considered Options

- **The two rows stay independent**, each deleted by its own call and no cascade either way: nothing hidden in the database and the simplest to build, but deleting a response in the app leaves the person's data behind, and erasing a person takes two calls.
- **The invite stays Completed with its data**: a Data Retention policy would delete the response and leave the same values readable on the invite.
- **The invite stays, with its data cleared**, as a cleared workflow run keeps its IDs: a row kept forever to preserve a count that the survey's response count loses too.
- **The invite becomes answerable again**: the nightly policy would reopen links that are years old.
- **Each code path that deletes a response also deletes the invite**: a path that forgets it, or one added later, leaves a Completed invite with no response.
- **The delete call also deletes the response**: one more way to delete a response, without the file and Hub clean-up the others run.
- **An erase call that empties the values and keeps the row**: a new half-state, and the external reference, which can itself name a person, would stay.
- **Deleting a workflow deletes its invites**: people hold those links in their inbox, and an invite already outlives the workflows licence (ADR 0076).
- **Keeping the deleted workflow's ID as plain text**: its invites could still be grouped, by an ID that points nowhere.

## Consequences

- Completed stays final while the invite exists (ADR 0069), but the number of completed invites drops when responses are deleted, as the survey's response count does.
- A person whose response was deleted sees "link invalid", not "already answered".
- A survey reset removes its started and completed invites. Unanswered ones keep working.
- The rule lives in a migration, so its tests need a real database. An invite removed with its response gets no audit event of its own; the response's event is the record.
- A response removed through its invite skips the file and Hub clean-up, as every response removed with its contact does today.
- The trigger also runs for the responses a survey's cascade removes, so deleting a large survey deletes its invites twice over.
- After a workflow is deleted, the list filter by `workflowId` no longer finds its invites.
- The browser key's hash goes with the row. The cookie in the respondent's browser then matches nothing and expires by itself, and a new invite has a new token and a new cookie.
- A workflow run's data can still name a deleted invite by its ID.

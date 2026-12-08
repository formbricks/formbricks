# A response is tied to its invite by the token on the response calls

A respondent's browser saves answers with two public calls: one creates the response when the first page is submitted, the other updates it on every later page. On an invite link the browser sends the invite's token in the body of both, as the optional field `inviteToken`, beside the pass a PIN-protected survey already sends there. The server finds the invite by the token's hash (ADR 0091) and takes everything else from the invite. Invites get no response route of their own.

On create, the server works inside the transaction that already evaluates quotas. It sets the response's `inviteId`, takes the contact from the invite, and writes the invite's Embedded Data onto the response over whatever the browser sent for those fields (ADR 0072 says which values apply), so quotas see the invite's values. The invite's timestamps are written in the same transaction (ADR 0092). With a valid token, the gate that checks the survey skips the PIN, email verification and the single-use link; survey status, answer validation, quotas and spam protection apply as on any survey link. A create that carries a token together with a `contactId`, a `userId` or a single-use ID is refused with 400: the invite page never sends them, so only a hand-made request does.

On update, a response that belongs to an invite must carry that invite's token. The response ID alone is not enough, as it is not enough on a PIN-protected survey. The server drops any incoming value for an Embedded Data field the invite holds, so those values can't change through the browser. The Management API can still change them.

An invite has at most one response, which a unique `Response.inviteId` enforces. A create for an invite that already has an unfinished response continues that response: its answers are merged in as an update would merge them, and the call returns the existing response's ID. This covers two tabs that submit at once and a create the browser sends again after its answer was lost. For the invite's expiry such a call counts as an update, so it is not refused when the invite expired after its response began. When the response is completed, the call is refused like any write to a completed response.

The contact comes from the invite, but the respondent never pays for the state of the customer's contacts. When the organization has no contacts licence at that moment, or the contact is no longer in the workspace's contact directory, the response is created without a contact and without the copy of the contact's attributes. It stays tied to the invite, and the invite keeps its contact. Otherwise the contact is set and its attributes are copied onto the response, as for any response with a contact.

## Considered Options

- **A response route only for invites**: its input could leave out the survey and the contact altogether, but it is a second create path that has to repeat every check the first one runs, now and whenever one is added, and the survey runtime would need two ways to save.
- **A signed pass handed out by the call that opens the invite**, as the PIN check hands one out: the token would stay off the write calls, but a pass needs an expiry while an open page may finish at any later time, and the response's `meta.url` holds the token anyway.
- **The response ID alone on updates**, as on other surveys: response IDs travel in webhook payloads, exports and the app, and the server reads the invite on every update anyway for the revoke check.
- **Silently ignoring a `contactId` sent with a token**: a caller's mistake or an attempt to pick the contact would look like success.
- **Answering 409 to the second create**, as a used single-use link does: the respondent sees "could not be submitted" for answers that were saved, and a retried create fails.
- **Setting the contact whatever the licence says**: contact data would be written while the feature is off.
- **Refusing the submit when contacts are unavailable**, as personal links do today: the respondent is stopped by something only the customer can fix.

## Consequences

- The client API's create and update inputs gain an optional field that only invite links use, and the survey runtime gains one optional prop. Both are additions, which is all the runtime may take until 7.0.
- The token is in a request body on every write. The response routes never log bodies and name the invite by its ID (ADR 0091).
- Every update of an invite's response reads the invite: for the token, the revoke check and the fields to protect.
- When two tabs answer the same question, the last write wins.
- A response can belong to an invite that has a contact and have no contact itself. Finding the person then goes through the invite.
- The invite page and both calls are served from the same origin, so a later check per browser can sit beside the token.

# Creating invites is all or nothing, and a repeated external reference changes nothing

One call creates 1 to 1,000 survey invites: `POST /api/v3/surveys/{surveyId}/invites`, with the rows in `invites`. The same call serves a system that asks for one invite per order and a nightly job that sends 100,000 in batches, and the Create invite step runs the same operation.

The call is all or nothing. Every row is checked before any is written: its Embedded Data against the survey's fields, its expiry, its external reference and its contact. When one row fails, the call answers 422, names each failing row by its position, and makes no invite. Other survey tools, and our own bulk call for member attributes, write the good rows and report the bad ones inside a 200. We refuse the whole call for three reasons: a caller that sends one row gets an error status for a refused invite, a caller that never reads per-row results can't lose invites without noticing, and a refused call can be sent again whole because nothing was written.

A row whose external reference already has an invite on that survey returns that invite as it is. Nothing in the row changes it: not its Embedded Data, its contact or its expiry. Each returned row says whether this call made it, and the call answers 201 when it made at least one invite and 200 when every row already existed. The two bodies are not compared, because a retry rarely repeats its body: a caller that wants "expires in 14 days" computes a new time on every try, and a comparison would fail exactly the retries this rule exists for. Changing an invite is the update call's job. Two calls that arrive together with the same reference end with one invite, and both return it.

The same reference twice inside one call is refused, because inside one call it is never a retry. A row without a reference always makes a new invite, and the call reads no `Idempotency-Key` header.

A row can name a contact by ID, by email or by user ID. When nobody in the workspace's contact directory matches, also because the workspace has no directory, the row fails like any other bad row. The call can ask for the invite to be made anyway, with one setting for the whole call; the invite is then made without a contact. So a contact is never dropped unless the caller asked for that. The contact and the external reference are fixed once the invite exists.

## Considered Options

- **Good rows are written and bad rows are reported per row**: one bad row doesn't hold back 999, and it is what other tools do. But a refused invite arrives with a success status, and the approved rule for an undeclared field is to refuse the call.
- **409 when a repeated reference carries other values**: nothing is ignored, but a retry that recomputes its expiry fails.
- **The repeated call updates the invite**: one call fewer for the caller, but create then does two jobs, and the refusal after the first open would appear on create too.
- **The first row wins when a reference repeats inside one call**: consistent with "same reference, same invite", but two rows for one occasion in one body are a caller's mistake, and the second row's values would be dropped.
- **An `Idempotency-Key` header**, as the Webhook trigger reads: it protects one request, where the external reference protects the occasion across calls, callers and the Create invite step. Two mechanisms for one promise.
- **Always making the invite when the contact isn't found**, as first planned for the Create invite step: one unknown person can't stop a batch, but the caller learns it only from an empty `contactId`, and the responses arrive tied to nobody.

## Consequences

- One undeclared field or one unknown contact in row 517 stops the other 999 rows until the caller fixes or drops that row. The error names the failing rows, up to the number of entries v3 reports.
- A caller that sends new values with a known reference gets a success and the old values. The per-row marker is the only sign.
- The whole batch is written in one database transaction.
- The create call's rate limit counts invites as well as calls, because one call makes between 1 and 1,000.
- The Create invite step shows the contact setting as a switch.

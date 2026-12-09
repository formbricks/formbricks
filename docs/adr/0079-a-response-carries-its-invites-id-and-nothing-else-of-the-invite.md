# A response carries its invite's ID and nothing else of the invite

A response that came from a survey invite is tied to it by `inviteId` (ADR 0094). Outside the invites API, that ID is the only fact about the invite that travels with the response. Its external reference, its status, its timestamps and its link stay on the invite.

- **The outgoing webhook body** gains `inviteId`, null when the response has no invite.
- **The v3 responses API** returns `inviteId` on the read of one response, beside the other fields that say where a response came from (`contact`, `displayId`, `singleUseId`). The list takes an `inviteId` filter, as it takes `contactId`. This is how a caller finds an invite's response, because an invite returns no `responseId`.
- **The v1 and v2 payloads stay as they are**, as they did for the last two fields a response gained.
- **In the app and in Workflows** the invite's ID is one more Survey info value. The catalog of built-in response values already feeds the response card's metadata, the table's columns, the export, the filters and the @ picker, so one entry reaches all of them. A Response completed run reads the invite's ID and nothing else from the invite.

The external reference does not travel, because Embedded Data already does that job. A caller who wants the order number on the response declares an Embedded Data field and sets it on the invite. The server writes it onto the response (ADR 0094), and from there it is in the webhook's `data`, the API, the table, the export, the filters and the Variables with no new code. The external reference keeps one job: asking twice for the same occasion returns the same invite (ADR 0075).

The app shows no link, because a link is returned only to callers who can write (ADR 0077), and no status, because a response that exists already says the invite was started or completed.

## Considered Options

- **The external reference on every response payload**, read through the invite or copied onto the response: a webhook receiver gets its own ID without a second call, as a single-use ID arrives today. But it is a second way to do what Embedded Data does, on every select that builds a response.
- **A nested `invite` object on the response**: room for more fields later, and an invitation to add them.
- **`inviteId` on the v3 list rows too**: a job that lists responses could match them to invites without reading each one. The list leaves out every field of this kind today.
- **`inviteId` on the v1 and v2 payloads**: additive, but those payloads were kept unchanged for the two fields before it.
- **Nothing in the app until invites have a screen**: responses from invites and from the multi-use link could not be told apart.
- **A badge of its own on the response card**: a second place to maintain beside Survey info.

## Consequences

- A caller who wants its own ID on the response sends it twice: as the external reference and as an Embedded Data field. A webhook receiver that knows only the reference keeps its own mapping or reads the invite.
- A job that lists responses does not see `inviteId` per row. It filters by it, or reads the Embedded Data field.
- The webhook body's key list is pinned by a test, so the new key is added there on purpose.
- `inviteId` becomes a reserved field name. A survey that already declares a field with that name is handled by the rule for the other built-in values.
- "Has an invite ID" is the filter that separates invite responses from the rest.

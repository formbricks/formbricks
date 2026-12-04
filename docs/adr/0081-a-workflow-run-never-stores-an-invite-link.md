# A workflow run never stores an invite link

A run saves each step's input and output for 90 days (ADR 0044). Everyone who can read the workspace reads them: in run detail, through the v3 runs API with a read-only key, and over MCP. Nothing in run data is hidden per viewer. An invite link is good for one response, and whoever holds it can answer in the invitee's place. The API returns it only to callers who can write (ADR 0077), and the invite keeps its token as a hash and an encrypted copy so that the database holds no working link (ADR 0068). A Create invite step's output saved like any other would undo both.

So the link is a Variable that exists only while the run executes:

- **The step's saved output has no link.** It holds the invite's ID, the contact's ID and whether this run made the invite.
- **The link is rebuilt from the invite** when the step finishes, and again when a retried job continues after it, by decrypting the invite's token as the API does.
- **A later step's record masks it.** An HTTP request saves the request it sent. Where that request contains the link, in its URL, a query parameter, a header or the body, the token is saved as `••••••`, as secret header values are. A response that echoes the link is masked the same way.
- **Send email saves no link.** It records the recipient and no body, and the link it used to save went with the chip (ADR 0080).

Run detail therefore shows `<public domain>/i/••••••?lang=de` to everyone alike, and there is no rule per viewer. Someone who needs the link reads the invite through the API by its ID, where write access decides.

The rest of what the step used is kept, under the rules run data already has: the survey's ID, the external reference, the expiry, the link parameters and the Embedded Data values as filled in. They are visible with read access, hidden over MCP without Responses: Read, and cleared by the run clock. The values are almost always copies of a payload or an HTTP response that the same run already stores, and a question such as "why did this response get an empty `agent_id`" can't be answered without them.

Run detail shows the invite's ID as text and never links to it. An invite has no screen, and it can be deleted while the run still names it (ADR 0078).

## Considered Options

- **Stored like any output**: nothing new to build, but a read-only API key handed to a reporting tool would hold a working entry to every invite a workflow made in the last 90 days.
- **Stored, and shown only to people who can edit the workflow**: an editor could copy the link from run detail. It needs the first hide-per-viewer rule for run data in the app, the REST API and MCP, and working links would still sit in plain text in the database and its backups.
- **The names of the Embedded Data fields without their values**: less personal data in a run, but the run already holds the payload the values came from, and the step couldn't be debugged.

## Consequences

- "Which link did this run send" can't be answered from run detail, only from the invite through the API.
- Every place where a step records what it sent has to mask the token. A step type added later that records its input has to do the same.
- A "Don't wait" HTTP request is sent by a separate job that rebuilds the call from the saved request. It has to put the link back from the invite, as it does for secret header values.
- A retried job that continues after the invite was deleted can't rebuild its link.
- The Embedded Data values a step filled in stay in run data until the run clock clears them, also after the invite or its response was deleted.
- A Test run's placeholder link is no secret and is saved as it is.

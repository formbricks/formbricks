# An invite's link is returned only to callers who can write

An invite link is good for one response, and whoever holds it can answer in the invitee's place (ADR 0091). The invite keeps an encrypted copy of its token, so every read could return the link. The API returns `link` only to a caller who can write: an API key with write on the workspace, a user who can edit the survey, an MCP grant with write on invites. A caller who can only read gets the same invite with `link: null`. Its status, external reference, timestamps, Embedded Data and contact are the same for both.

A caller with write access can make invites and gets their links back, so a link adds nothing to what write already allows. A read-only key is different: it is the kind handed to a reporting tool or a dashboard, and with the link in every read it would hold a working entry to every invite not yet completed. The Webhook Secret URL follows the same rule and is shown only to people who can edit its workflow (ADR 0057).

Access otherwise follows the survey's responses. Reading invites needs what reading that survey's responses needs, because an invite holds the same kind of private data and a restricted survey stays hidden. Creating, changing and revoking need write on the workspace and on the survey, as creating a response through the API does. The audit log records these writes without Embedded Data values and without links.

## Considered Options

- **Every caller who can read invites gets the link**: one shape for everyone, but read access then includes the ability to answer for every invitee.
- **The link only in the answer of the create call**: nothing to decide on reads, but a system that lost the answer, or one that sends reminders from the list, could never get the link again without write access anyway.
- **A permission of its own for links**: the finest control, but a third level beside read and write in API keys, team permissions and MCP grants for one field.
- **Leaving the field out for read-only callers**: a caller can't tell "you may not see it" from "this version has no such field". `null` says the field exists.

## Consequences

- One field of the invite depends on who asks. The API reference has to say so.
- A tool that lists unanswered invites to send their links again needs a key with write access.
- Reads are not audited, so a caller with write access can collect links without leaving a record.
- Over MCP, an agent whose grant includes write on invites can read links, and with them answer in an invitee's place.

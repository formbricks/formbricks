# A Response completed run reads the response's server-side values under `response.`, and a link that opens it

A Response completed run reads the response's answers, its Embedded Data and some Survey info values as `response.<name>` (ADR 0045). It could not read the values that only the server knows: the response's ID, its country, browser and device, when it started and finished. They are named in the catalog of built-in response values that the exports, the filters and the webhooks read. That catalog marks them as known on the server only, so that a picker inside a running survey doesn't offer a value the browser can't have yet, and Workflows had copied that filter. A run executes on the server after the response is stored, so the values are known by then. There was also no link to one response: the Responses page opens a response in a modal that has no address.

So a Response completed run reads them, under the names they already have:

- **Under `response.<name>`, in the Survey info group.** No new prefix and no new grammar: each trigger has one prefix for its own data (ADR 0086), and a response's is `response.`. The `run.` prefix stays free.
- **The values added:** `responseId`, `surveyId`, `country`, `browser`, `os`, `deviceType`, `startedAt`, `finishedAt`, `durationSeconds`, `openedByCreativeId`, `openedByCreativeName`, and `inviteId` (ADR 0079).
- **Left out:** `ipAddress`, the most sensitive of them and stored only when the survey captures IPs; `finished`, which is always true on a completed response; and the time spent on each question, which would need a second path per question.
- **Two values that only Workflows have.** `response.contactId` is the ID of the response's contact. It is listed only when the organization has the contacts licence, and without the licence a run reads it as empty. `response.responseLink` is a link that opens the response in Formbricks.
- **The link opens the response in its modal.** It is the survey's Responses page with `?responseId=<id>`, built from the app's configured URL and never from a request. The page opens that response on load, also when it is not on the first page or is hidden by a filter, and shows a notice when the response no longer exists. Opening it needs a login and access to the survey, as the page does.
- **Timestamps are in UTC.** `startedAt` and `finishedAt` are full timestamps whose offset is `Z`, such as `2026-12-07T08:00:00.000Z`, as the catalog, the exports and the API give them. `durationSeconds` is a number.
- **A survey's own field wins.** When a survey has a question or an Embedded Data field with the name of a built-in value, a run reads the survey's field and the picker lists only that one. This is the rule the earlier Survey info values have, and it holds for the new names too. New fields can't be given a built-in name, and `inviteId`, `contactId` and `responseLink` join that list.
- **Read when the run executes.** The values come from the stored response, so a Test run against a response and a Send test request read them as well.

## Considered Options

- **A new prefix, `responseInfo.`**: no clash with a survey's fields. But Survey info would be split over two prefixes, and the grammar, the API schema, the OpenAPI text and MCP would change.
- **Under `run.`**: these are facts about the response, not the run, and a Webhook or a scheduled run has none of them.
- **Only the values the brief names** (ID, country, timings): a shorter list, but browser, OS and device type are stored beside the country.
- **The time per question**, under a path such as `response.<questionId>.time`: more complete, for a change to the Variable grammar that nobody asked for.
- **The IP address, always or where the survey captures it**: the survey's owner chose to collect it. But it could then be sent on by email or by an HTTP request, the picker would differ per survey setting, and adding it later is easy while removing it breaks workflows.
- **The contact ID on every plan**: one rule less, but it shows contacts to organizations that have none (ADR 0076).
- **No contact ID**: a workflow that invites the respondent to a second survey would have nothing to put in the Create invite step's Contact setting (ADR 0080).
- **A link to the Responses list**: nothing to build on the page, and the reader has to find the response.
- **The page also writes `?responseId=` when a response is opened by hand**: a link copied from the browser would then work the same way. More work on the page, and not needed for the Variable.
- **The built-in value wins for the new names**: every survey could reach every value, but a saved workflow that reads a survey's own `contactId` would change its value on upgrade.
- **Timestamps in the organization's time zone, or a date beside them**: easier to read in an email, but the same response would give one string in a workflow and another in the API.

## Consequences

- On a survey that has its own field with a built-in name, the built-in value can't be reached from a workflow.
- `country` is empty without a proxy that sets it and when the survey anonymizes responses. On some setups a respondent can set it, so it is fine to send or to branch on and is never a security check.
- `finishedAt` is the time the response was last written. A run that executes late, after someone changed the response, reads the later time.
- `inviteId` and `contactId` are empty for a response without an invite or a contact, so a Filter step can tell those responses apart.
- A timestamp reads as UTC in an email, and authors can't reformat it until value steps exist. It passes the Create invite step's rule for an expiry date.
- The values a step used are kept in run detail like every other Variable, and are cleared with the run's content (ADR 0044).
- The link is no secret, and a reader without access to the survey can't open it.
- A Webhook or a scheduled run has none of these values, and Enable already refuses a `response.` Variable there.
- The Variables docs page, the MCP handbook and tool descriptions, and the API v3 descriptions of a Variable list the new names. The grammar and the schemas don't change.
- A fixed email still inserts nothing but an invite link (ADR 0082).

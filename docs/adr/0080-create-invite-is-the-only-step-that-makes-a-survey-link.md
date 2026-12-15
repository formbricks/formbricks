# Create invite is the only step that makes a survey link, and it runs the invites API's create operation

A workflow gets a survey link from one place: a Create invite step (`actionType: "create_invite"`). The step runs the operation behind `POST /api/v3/surveys/{surveyId}/invites` with one row (ADR 0075). The operation marks the invite `source: workflow` and sets its workflow's ID, which an API caller can't do. Send email makes no link and writes nothing to an invite. Its Survey link chip goes, with the `surveyLink` setting, the `#survey-link#` body token, the toolbar button and the link that carried run data as visible URL parameters. This replaces the "Create survey link" step planned earlier (ENG-7398), which would have built that kind of link as a step of its own.

The chip is on `main` and in no release, so the Part 3 build deletes it outright: no migration, and no deprecated name in API v3 or MCP, because ADR 0050 covers released names only. Staging workflows that use it are edited by hand. This rests on no release being cut from `main` before the step lands.

## Settings

Only the survey is required.

- **Survey**: a link survey of the workspace, picked from a list, never a Variable.
- **Embedded Data**: one row per field of the survey that isn't locked. A value is text with Variables, up to 2 KB. A row that fills in empty is left off the invite. A Variable that is a row's whole value keeps its type, as in an HTTP request body.
- **Contact**: one of contact ID, email or user ID, with a value that is a Variable or text, and a switch, "Create the invite even when the contact isn't found", off by default.
- **External reference**: text with Variables.
- **Expires**: never, which is the default; after 1 to 3,650 days, counted from the moment the step runs; or on a date. A date is picked in the editor, shown in the organization's display time zone and stored as an exact moment, or it is a Variable that holds a full time with an offset, the form the API takes.
- **Extra link parameters**: up to 30 rows, each key once, from a fixed list: `lang`, `startAt`, `skipPrefilled`, `source`, the five `utm_` keys, `country`, and the prefill of one question of the step's survey. Saving refuses any other key, and it refuses an Embedded Data field's name, whose value belongs in the Embedded Data setting where it stays private. A value is text with Variables, up to 2 KB, URL-encoded; one that fills in empty leaves its parameter off. The step appends them to the bare link itself (ADR 0091), and the finished link may be 2 KB at most.

## Outputs

Later steps read `steps.<stepId>.surveyInviteLink`, `steps.<stepId>.surveyInviteId`, `steps.<stepId>.contactId` (empty when the invite has no contact), `steps.<stepId>.contactEmail` (the contact's email attribute, so a run without a respondent or payload, such as a Schedule run, can email the contact), `steps.<stepId>.isContactFound` (false when the contact wasn't found and the step made the invite anyway, so a condition can branch on it) and `steps.<stepId>.isNewInvite`. They are named by the step's ID like every step output (ADR 0045), so a workflow with two Create invite steps has two sets, and the @ picker shows each as a group, "Create invite · " and the step's name. `isNewInvite` is false when the external reference already had an invite: the step then returns that invite unchanged, whoever made it, and a Filter on `isNewInvite` keeps a second run for the same occasion from sending a second message.

## Loud, never silent

The chip checked little and dropped what didn't fit. The step refuses instead, at both moments.

Enable is refused when the survey is missing, is not a link survey, is archived or is not visible to the whole workspace, which is the rule a trigger's survey already has; when an Embedded Data row names a field that is undeclared, locked, reserved or computed by the survey's logic; when a prefill names a question the survey doesn't have; when a picked expiry date is in the past; when a Variable can't exist at that step; and when the step names a contact and the organization has no contacts licence. A draft, paused or completed survey doesn't block, as in the API.

At run time the operation checks again. Any refusal fails the step for good, without a retry, and its error names the field or the Variable, never the value:

- **A field was removed or locked after enabling.** The step fails. The value is not dropped.
- **The contact isn't found**, also when the value fills in empty or the workspace has no contact directory. With the switch off, the step fails. With it on, the invite is made without a contact and `contactId` is empty.
- **The contacts licence lapsed.** The step fails and makes no invite (ADR 0076). The switch doesn't cover this. Without the licence the editor doesn't offer the Contact setting, and a step that already has one shows a notice with a way to remove it.
- **The external reference fills in empty or invalid.** The step fails. It does not fall back to "no reference", which would make a new invite on every call for an occasion that should have one.
- **The expiry is not later than now.** The step fails. It does not make an invite that never expires.

## Runs, retries and Test runs

The step follows the rule Send email follows (ADR 0047): a retried job never repeats a finished step, and a step that was cut off in the middle is not run again. So a retry can't make a second invite, and the step derives no external reference from the run. Left empty, the reference stays empty and every run makes a new invite.

A Test run makes no invite (ADR 0049). It runs every check the real step runs, looks the contact up for real, reports what it would create, and gives later steps a placeholder link that opens nothing. A real invite would take the external reference: a test with `order-123` would create the invite for that order, and the real run would later get a link a test made.

The step writes no audit event. No run or step is audited today, the run is the record, and the invite names its workflow. Edits to the workflow stay audited, with the step's values hashed. The step has no cap of its own: a workflow has at most 25 steps, a run takes one branch, and how many runs start is the run queue's to cap.

## Considered Options

- **The chip stays and makes an invite behind the scenes**: nothing changes in the email editor, but two places make links, and an HTTP request can't use the one in the email.
- **Existing steps keep their URL-parameter links until 7.0**: needed only if the chip had shipped.
- **An `invite.` prefix for the outputs**, as the documents wrote them: it can't say which step when a workflow has two.
- **A reference derived from the run and the step when none is set**: a step cut off in the middle could be run again safely, but our IDs would fill a field that belongs to the caller and is unique per survey.
- **Lenient, as the chip was** (leave off a field the survey no longer takes, make the invite without the contact): no run fails, and the author learns of it from responses that miss data or belong to nobody.
- **A real invite in a Test run**: the author could open the link, but tests would take real external references and leave invites on the survey that nothing removes.
- **Free-text keys for link parameters**: any key the survey reads, including `userId`, `suId` and `verify`, which an invite already answers. A list can grow later; free text can't be taken back.
- **Expiry in days only**: simpler, but it can't say "until 31 December".
- **An invite without an expiry once a picked date has passed**, or ending the run as completed: both hide that the workflow is out of date.
- **An audit event per invite made by a step**: at 100,000 invites a night the log would hold little else.
- **The Invites permission for an MCP client that saves the step**: a client with Workflows: Write can already send response data to any URL through an HTTP request, and a tool declares its permissions per tool, not per content.

## Consequences

- Editing a survey can fail an enabled workflow's runs: removing or locking a field the step fills, archiving the survey, or restricting who sees it. The survey editor doesn't warn about it today.
- A workflow with a picked expiry date fails its runs from that date on, until someone changes it.
- If a worker dies between writing the invite and saving the step's result, the run fails and an unanswered invite exists that no run points to.
- A step with an external reference could be run again safely. The step doesn't use that; the run queue may.
- `steps.<stepId>` paths grow beyond `status` and `body`: the path grammar takes a set of outputs per step type.
- `create_invite` is a new action type in the definition schema, API v3 and MCP, and it is additive. During a rolling upgrade an older worker fails a run that reaches the step.
- An MCP client with Workflows: Write can build a workflow that makes invites and posts their links to a URL of its choice. The spec's prompt-injection assessment covers it.
- A Response completed workflow that invites the respondent to another survey needs the response's contact ID as a Variable.
- Send email's body can't place a survey link until a Create invite step runs before it. A fixed email may insert that link and nothing else (ADR 0082), and the run never stores it (ADR 0081).

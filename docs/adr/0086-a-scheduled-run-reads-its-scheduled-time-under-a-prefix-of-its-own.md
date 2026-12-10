# A scheduled run reads its scheduled time under a prefix of its own

A run reads its trigger's data as Variables: a Webhook run under `payload.`, a Response completed run under `response.`, and both read earlier steps under `steps.` (ADR 0045). A scheduled run has no payload and no response, and no Variable held a date or a time. An HTTP request to another system needs to say "as of when", and authors can't reformat a date until value steps exist.

So a scheduled run gets a fourth prefix, `schedule.`, with two values:

- **`schedule.scheduledAt`**: the time the firing was due, as a full timestamp with the offset of the trigger's time zone, such as `2026-12-07T09:00:00+01:00`.
- **`schedule.date`**: that day's date in the trigger's time zone, such as `2026-12-07`.

Both come from the firing, not from the clock when the run starts. A run that starts late, also the one late run after an outage (ADR 0084), and a retried job see the same values. The steps of a Schedule workflow can use `schedule.` and `steps.` Variables; Enable refuses a `payload.` or `response.` Variable there, by the check that already exists per trigger.

**A Test run** uses the next time the draft's schedule would fire, so it shows what the next real run will see. A caller of the API or MCP may send another time. The editor asks for nothing.

## Considered Options

- **Only `schedule.scheduledAt`**: the smallest addition, but an author who needs the bare date in a URL or an email subject could not get it.
- **Under `payload.`**: no new prefix. But a Payload is what a Webhook received, the @ picker would show a "Payload" group on a schedule, and the Webhook's rules for the expected payload would need an exception.
- **A `run.` prefix for every trigger** (`run.scheduledAt`, later `run.id`): more general, but "scheduled" means nothing on a Webhook run, and it would settle a namespace for all triggers here. ADR 0045 keeps `run.` free.
- **The moment the run starts**: a late or retried run would see another value than the firing it belongs to.
- **A Test run with the moment of the test, or a time the author picks each time**: the first is a time the schedule never produces, and the second is one more form for a value most authors don't care about.

## Consequences

- This amends ADR 0045: four prefixes are accepted, and each trigger has one for its own data.
- No Variable holds the current time.
- The @ picker shows one group with two values on a Schedule workflow.
- A date in another format, or a time in another zone, waits for value steps.
- A Test run of a Schedule workflow needs no input, unlike the other two triggers.

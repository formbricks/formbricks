# Showing a survey again after some days is a recontact option with its own clock

"Show at intervals until they respond" keeps a website & app survey away from a visitor for a set number of days after they saw it, and for good once they respond. It counts from the visitor's last display of this survey. It is not part of the Cooldown Period, whose one clock restarts whenever any survey shows, so on a site with ten surveys a wait of 30 days would say little about any one of them.

The editor shows it as a fifth recontact option, but it is stored as "Show only once" with a number of days: `displayOption: "displayOnce"` and `displayIntervalDays` (1 to 365). Without days, `displayOnce` means what it always did. Everything older than this option reads such a survey as "Show only once": the previous release's pods during a rolling upgrade or after a rollback, the Old JS Core, Old SDKs, and integrations on API v1. They show it too rarely, never too often, and nothing fails. The API, MCP and Formbricks files use the same two fields.

A survey therefore has two settings in days. `displayIntervalDays` is the wait after this survey. `recontactDays`, despite its name, is the survey's own Cooldown Period, the wait after any survey. Both must have passed before the survey shows, and picking the new option doesn't switch the Cooldown Period off.

A Pop-up that holds a survey follows that survey's recontact options and has no rule of its own (PRO-320). Showing the Pop-up is a display of the survey, so there is one history and one place to set the rule.

## Considered Options

- **A new `displayOption` value**: says what it means, but the previous release doesn't know the value, so its pods could fail to read such a survey during an upgrade or after a rollback, and API v1 would return a value its clients have never seen.
- **"Until they respond" with a number of days**: just as compatible, but whatever ignores the days would show the survey on every trigger.
- **Count a survey's own Cooldown Period from its own last display**: no new setting, but surveys that already use one would silently show at other times.
- **A rule on the Pop-up**: would work without a survey, but it needs a second history, kept per browser, and two waits that can contradict each other.

## Consequences

- Code that reads `displayOption` alone sees "Show only once". Whatever names or summarises the option has to read the days too.
- Days count only with `displayOnce`. API v3 refuses them with any other option. The editor and API v1 clear them when the option changes, so a client that has never heard of them isn't refused.
- A site on the Old JS Core and an app on an Old SDK show the survey once. Their history is kept, so the days count once they move to a newer version.
- While an upgrade runs, a save that picks the option and reaches a pod of the previous release loses the days.
- With the Cooldown Period on, another survey can still delay this one, and a number of days shorter than the Cooldown Period has no effect.
- A press on a Feedback button or a Banner opens the survey whatever the days say (ADR 0006). It is a display, so it starts the days again, also for a Pop-up holding the same survey.
- Days are full 24 hours, as for the Cooldown Period. Displays from before a survey switched to this option count.
- An identified contact's history reaches their other devices when those sync, up to 30 minutes later.

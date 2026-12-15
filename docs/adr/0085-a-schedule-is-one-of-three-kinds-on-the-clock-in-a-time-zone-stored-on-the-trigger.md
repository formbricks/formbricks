# A schedule is one of three kinds on the clock, in a time zone stored on the trigger

A Schedule trigger (`triggerType: "schedule"`) keeps its schedule in the trigger's `config`, as Response completed keeps its survey there. The config holds a time zone and one schedule object whose `type` names its kind and which carries only that kind's fields:

```json
{ "timeZone": "Europe/Berlin", "schedule": { "type": "days_of_week", "days": ["mon", "wed", "fri"], "time": "08:00" } }
{ "timeZone": "Europe/Berlin", "schedule": { "type": "every_n_minutes", "minutes": 15 } }
{ "timeZone": "Europe/Berlin", "schedule": { "type": "every_hour", "minute": 30 } }
```

- **Every N minutes.** N is 10, 15, 20 or 30. Runs fall on the clock: :00, :10, :20 and so on in each hour.
- **Every hour.** The author picks the minute, 0 to 59. The editor starts at :00.
- **On days of the week at a time.** One to seven different days and one time of day, on the 24-hour clock, to the minute. All seven days is the daily schedule.

**On the clock.** The next time follows from the schedule and the current time alone. No starting point is stored, so a workflow runs at the same times after it was disabled and enabled again, and after a new version.

**The time zone** is an IANA name such as `Europe/Berlin`, required on all three kinds, also through the API and MCP. The editor fills in the organization's display time zone, or UTC when none is set, and the author can change it. It is stored on the trigger, so a later change to the organization's setting moves no enabled schedule. A zone the server doesn't know is refused on save.

**Daylight saving.** A weekday schedule runs once on every chosen day. A time the clock skips runs later by the length of the gap (02:30 runs at 03:30). A time that comes twice runs at the first one only. "Every hour" and "Every N minutes" keep going in real time, so the short day has 23 hourly runs and the long day has 25.

**The next time is computed on the server** with `Temporal`, which is built into the Node version the app requires. No cron library is added. The editor reads "Next run" from the API (ADR 0083).

> Update: the next time is computed with the `Intl` API instead of `Temporal`, because TypeScript 5.9 in the repo has no `Temporal` types. The wall-clock helper lives in `packages/workflows/src/schedule/time-zone.ts`; the daylight saving rules above are unchanged, and the Create invite step's picked expiry date uses the same helper.

The field names are final in the engineering spec.

## Considered Options

- **Any N, counted from the moment of enabling**: flexible, and it spreads load. But the times move on every re-enable, a starting point has to be stored, and "when does it run" can only be answered by showing the next run.
- **Any N, counted from midnight**: predictable, but uneven at midnight when N doesn't divide the day.
- **A fixed offset per workflow** for interval schedules: these would never all fire together, but the author can't predict the minute, and it does nothing for daily schedules.
- **Hourly always at :00, or at the minute of enabling**: no field, but nobody could move their workflow off the top of the hour, or the minute would change on every re-enable.
- **A cron expression**: compact and ready for an advanced field. But the glossary avoids "cron", the editor would have to parse it back into a form, and agents would send patterns that look valid and are refused.
- **Flat fields with a frequency**: fewer levels, but `minutes` together with `days` could be written and would need extra rules to refuse.
- **The author's browser time zone as the start value**: "9:00 my time" without thinking, but two editors in different countries get different defaults, and the Create invite step shows its dates in the organization's zone.
- **The organization's zone read at each firing**: schedules would follow the setting, so an admin who changes a display setting would move every enabled workflow.
- **Following the wall clock literally**: once a year a nightly workflow would not run, and once a year it would run twice and be billed twice.
- **A skipped time runs at the jump** (03:00): a little earlier, but it differs from calendar tools, and 02:15 and 02:45 would both fire at 03:00.
- **cron-parser for the next time**: it is installed only through BullMQ, in a version its authors no longer maintain, and we measured edge cases at daylight saving where it runs a workflow twice or not at all.

## Consequences

- There is no 45 or 90 minutes, no "every N hours", no monthly schedule, no cron field, no second time of day on one trigger and no end date. Each can be added later as a new kind without changing the three.
- All interval schedules fire on the same minutes of the hour, in addition to the burst that daily schedules cause at popular times (ADR 0083).
- D29 named the workspace's time zone as the default. A workspace has none, so the organization's is used.
- In a time zone that is offset by 30 or 45 minutes, the minutes are those of the local clock.
- When a country changes its clock rules, a next-run time that is already stored can be off for one firing after the server gets the new rules.
- The list of time zones lives inside the organization settings form today. The trigger's form needs it as a shared component.

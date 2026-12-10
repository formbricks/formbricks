# A Schedule trigger is fired by one tick over a next-run time in Postgres

A workflow with a Schedule trigger starts runs at the times its schedule sets (ADR 0085). Nothing fired a schedule per workflow before: recurring jobs are a fixed list declared in code, and every web process registers them in Redis through BullMQ when it starts. There is no worker deployment and no leader. On Formbricks Cloud the workers run inside the web pods, EU production's Redis is a serverless Valkey that BullMQ's documentation calls incompatible, and a pod that stops gives a running job 30 seconds.

So the schedule lives in Postgres, beside the workflow's status, and one recurring job reads it:

- **A table of its own, `WorkflowSchedule`.** One row per enabled workflow with a Schedule trigger: the workflow, its workspace, the next-run time (indexed) and the last run it started. The row is written in the transaction that changes the workflow's status. Enable inserts it with the next time strictly after now, so enabling never starts a run. Disable and archive delete it. Deleting the workflow or its workspace deletes it by cascade. An enabled workflow can't be edited, so a new version always comes from disable, edit, enable, and nothing else moves a schedule.
- **One tick a minute.** A recurring job, declared like every other one, runs every minute on the shared queue. It takes the rows whose next-run time has passed, oldest first, 250 at a time, and stops after about 20 seconds. What is left stays due for the next minute, so a tick that is cut off loses nothing.
- **One transaction per firing.** The tick moves the row's next-run time on, only if it still holds the value the tick read, and inserts the run with an idempotency key built from the firing's scheduled time. Runs are already unique per workflow and key. That is what gives one run per firing with several web processes, a retried tick or two ticks that overlap. No lock is taken and no state is kept in Redis.
- **Then the run goes the way of every run.** It records the version that is enabled at that moment and the trigger type `schedule`, sends its billing meter event and is put on the queue. If that last step is lost, the existing run reconcile job sends it again.
- **A licence that is off stays quiet.** When the organization's Workflows licence is off at a firing, the tick starts no run and writes no skipped row (ADR 0084), only a log line, and moves the next-run time on. Runs come back by themselves with the licence, as they do for Response completed.
- **Nothing spreads a burst.** Every workflow due at 09:00 gets its run in the same tick. How many execute at once is the run queue's to cap.
- **50 per workspace.** A workspace can have 50 enabled workflows with a Schedule trigger. The count is checked in the enable transaction and the refusal names the limit. A schedule needs no daily run cap: it can't fire more than 144 times a day.

## Considered Options

- **A BullMQ job scheduler per enabled workflow**: exact to the second and no migration, and BullMQ carries 10,000 of them easily. But Redis would hold a second copy of what Postgres owns. Every enable, disable, archive and delete has to keep it in step, a cascade delete never passes through that code, a repair sweep is needed anyway, and a lost Redis has to be rebuilt. BullMQ's rules for missed runs and daylight saving would be fixed for us. Twenty started this way and replaced it with a tick two months later.
- **The tick plus a delayed job per firing**: runs would start on the second. More parts, and a queued firing has to be checked again when it runs. The shortest schedule is 10 minutes, so a minute of delay does not matter.
- **A tick with no stored next-run time**, which works out every trigger each minute (Twenty today): it needs a cache to stay fast and a Redis lock against double runs, and a late tick loses firings without a trace.
- **Columns on the workflow row**: no new table. But each firing would change the row's last-updated time, which the editor uses to detect conflicting edits (ADR 0035) and the list sorts by. ADR 0048 kept Webhook call data off the row for the same reason.
- **A queue of its own for the tick**: it would never wait behind a long job. It costs a worker and two Redis connections per web process, and a late tick only makes runs late (ADR 0084).
- **Spreading a burst on purpose**: smoother load, but runs would start later than they must, and bursts at 09:00 exist with or without it.

## Consequences

- A run starts up to a minute after its scheduled time, plus the time it waits in the queue.
- Losing Redis loses no schedule. A tick that didn't run makes its firings late.
- The migration only adds a table, so servers of the previous release are not affected by it. During a rolling upgrade an old server can take a tick job it doesn't know and drop it, which delays those firings by a minute. What an old server does with a scheduled run's job belongs to the rolling upgrade plan.
- On a server with one worker, a long job on the shared queue delays the tick.
- "Next run" is read from the table, and the API returns it.
- Nothing watches whether the tick runs. Cloud has no alert on waiting or failed jobs today.
- One workspace adds at most 50 rows to a tick and 7,200 scheduled runs to a day.

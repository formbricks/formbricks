# A schedule has at most one run outstanding, and a firing that starts none is a skipped run

A Schedule trigger's firings come from a tick over a stored next-run time (ADR 0083). Two things can go wrong between a firing and its run. The tick may not have run for a while: every web process was down, Redis was down, or a self-hosted server was switched off. Or the workflow's previous scheduled run may still be waiting or running, which happens only when runs are held back by a cap or a busy queue, because a run may take 5 minutes and the shortest schedule is 10.

One rule covers both: a schedule never has more than one run outstanding.

- **Missed firings give one late run.** When the tick is back, the first missed firing runs, however late it is. Its scheduled time is the time it missed (ADR 0086). The missed firings after it are dropped, and the schedule goes on from the next future time.
- **A firing is skipped while the previous run is unfinished.** If the last run the schedule started is still queued or running, the firing starts no run. A firing that is both late and blocked is skipped too.
- **Time spent disabled is not missed.** Enabling again starts from now (ADR 0083). Nothing is made up and nothing is shown as skipped.

A firing that starts no run is still shown, in the Runs view, where an author looks for what happened:

- **A run with the status `skipped`** and a reason: the previous run had not finished, or Formbricks was not running. It is created in that status, never queued, never billed, and not counted as usage.
- **One row per gap.** A firing skipped behind an unfinished run gets one row. The firings dropped after an outage get one row together, with their number and the first and the last scheduled time.
- **Deleted whole.** A skipped row is deleted when a run's content would be cleared, after 90 days by default. It is not usage, so nothing needs it longer.
- **Not for a missing licence.** A firing without a Workflows licence writes no row (ADR 0083).

## Considered Options

- **A late run only within a grace time**: a Monday report would never arrive on Wednesday. It adds a second rule and a number to explain, and a daily run missed by a two hour outage would be gone.
- **Skip everything missed** (Twenty, Windmill): nothing runs late, but a missed daily or weekly run is gone without a word.
- **Catch up every missed firing**: complete, but a burst of stale runs right after an outage, each billed, with every email sent again.
- **Start every firing** like a Webhook call, or let a few pile up first: the simplest count. But it only happens when the queue is already behind, the extra runs are billed, and they later execute back to back.
- **Only the last skipped firing, shown on the trigger**: two columns and no new status, but no history.
- **Reuse `canceled`**: no new status in the public API. A later Cancel button would then share its status with firings that never ran, and the Usage page would have to tell them apart.
- **One row per dropped firing**: an exact history, and about 430 rows per workflow after a weekend without a server.
- **Server logs only**: nobody but an operator could say why a run didn't happen.

## Consequences

- `skipped` is a new value in the public run status of API v3 and MCP. It is an addition, but a client that handles each status has to handle it.
- The Usage page, the usage telemetry and the billing meter leave skipped rows out. The reconcile jobs ignore them, as they do every finished run.
- A run stuck in "running" blocks its schedule until the reconcile job fails it, after one hour today; the run time limit will shorten that. A queued run that nothing picks up is failed after 24 hours. Each firing in between is a skipped row, up to 144 a day for one workflow.
- With no grace time, a weekly report can arrive days late after a long outage.
- A schedule adds at most one queued run per workflow, so the scheduled runs waiting at once never exceed the number of enabled Schedule workflows.
- The schedule's row keeps the ID of the last run it started, so the check needs no new index on runs.
- This amends ADR 0044: a skipped row does not stay until its workflow is deleted.

> Amended by ADRs 0087 and 0088: a run stuck in "running" is failed 2 minutes after its time limit (about 10 minutes after it started, not one hour). A run that waits behind its organization's cap blocks its schedule until it starts, or for 24 hours at most.

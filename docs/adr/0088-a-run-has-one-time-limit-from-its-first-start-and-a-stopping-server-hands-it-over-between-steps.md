# A run has one time limit from its first start, and a stopping server hands it over between steps

A run had no total time limit. One HTTP request step could wait about 50 seconds and a workflow has up to 25 steps, so a run could take about 20 minutes. BullMQ has no job timeout. Workers run inside the web processes, and a web process that is told to stop (a deploy, a scale-down, a node replacement) has 30 seconds on Formbricks Cloud and in the Helm chart, and 10 with plain Docker. A run that was cut off while an email or a call was in flight stayed in `running` for an hour before it was failed.

So a run gets one clock, and a stopping server gives its runs away:

- **One clock from the first start.** `WORKFLOW_RUN_TIME_LIMIT_MS`, default 300000 (5 minutes), counts from the time the run first went to `running`, which is stored on the run and written once. Retries, the pauses between them and hand-overs all count. Time spent `queued` before the first start does not.
- **Checked before each step.** Before a step starts, the run checks three things: the deadline has not passed, the run is still `running`, and its server is not stopping. A run over the deadline fails with "Run time limit reached" and is not retried.
- **An HTTP request in flight is cut at the deadline.** A try waits `WORKFLOW_HTTP_REQUEST_TIMEOUT_MS`, default 30000 (30 seconds, was 10), or the time the run has left if that is less. A step still gets 4 tries, but a try starts only while time is left. A step that ran out of time fails with the run's time limit error. Other steps take seconds and are left to finish, so a run ends at the limit give or take one short step.
- **A stopping server hands its runs over.** A run finishes the step it is on, starts no further step, and its job goes back to the front of the queue without using up an attempt. Another web process continues it from the stored step results, as a retried job does. The run stays `running`, and keeps its slot under the organization's cap (ADR 0087) and its clock.
- **A step that is cut off is never run again.** A step with an effect outside the run that was in the middle of its work when its server died, or that outlasted the stop window, is not repeated: the email or the call may have gone out. The rule has no exception per step, also not for a Create invite with an external reference. The run fails with "The run was interrupted while a step was in progress", and the step shows that its outcome is unknown.
- **An interrupted run is failed within minutes.** The reconcile job fails a run that is still `running` 2 minutes after its deadline: 7 minutes after its start by default, found by a sweep that runs every 3 minutes. Before, it was 1 hour after the run's last write. The threshold follows from the time limit and is no setting of its own.
- **A "Don't wait" request is bounded by its tries.** Its job has no time limit of its own: 4 tries of 30 seconds end it after about 2 minutes. When its server is told to stop, it finishes the try in flight and makes no further try. A request still "sending" after 10 minutes (was 1 hour) is marked failed, "may or may not have reached its target".
- **A Test run has the same time limit and is outside the caps.** The check is part of the shared walk. A Test run executes in the request with fake effects (ADR 0049), takes no slot on the queue and is not counted toward an organization's cap. One whose request was cut short is still failed after 10 minutes.
- **Steps that never started are shown as such.** Run detail shows them as "Didn't run", as it does after any failed step.

## Considered Options

- **Check the deadline between steps only**: nothing in flight is cut, and a run can go over by a whole HTTP step, about 2 minutes.
- **A clock per attempt**, kept in memory: no read of the run row, but three attempts could total 15 minutes, and the limit would no longer say how long a run can block its schedule.
- **Fewer tries per HTTP step** (2 instead of 4): a step would be a minute at most. Retries mostly help with targets that answer fast with 429 or 5xx, which cost little time, and a hanging target is already bounded by the run's limit.
- **Keep running when the server stops, and only detect faster**: less to build, but a run longer than the stop window would end as failed on most deploys.
- **Fail every run in flight when the server stops**: the most predictable, and every deploy would fail runs.
- **Run a cut-off step again when it is safe**: fewer failed runs after a crash, but each step type would need its own rule for "safe", and Send email and HTTP request can never have one.
- **Revoke an invite that a failed or interrupted run made**: tidier, but a revoke can't be undone.
- **The run's time limit for a "Don't wait" request, counted from the hand-off**: one limit for everything, but a call that waited behind the cap could fail before its first try.
- **One try per job for a "Don't wait" request**: a call would never hold a slot for more than 30 seconds, but it rewrites how the job claims its step so that a call is never sent twice.
- **Count Test runs toward the cap**: the Test button would hang exactly when an author is looking into a backlog.

## Consequences

- The worst case for one run goes from about 20 minutes to 5.
- After a hand-over, later steps read an earlier HTTP response from the run log, which keeps 64 KB of it. That was already so for a retried job.
- A handed-over run that is not picked up again before its deadline fails with the time limit error.
- A step that takes longer than the stop window is still cut off. With plain Docker the window is 10 seconds, so the self-hosting docs say to raise it where workflows call slow targets.
- A Create invite step that was cut off can leave one unanswered invite that no run points to, and a run that fails after a Create invite step keeps its invite. Nothing removes or revokes either (ADR 0080).
- An interrupted run blocks its schedule for about 10 minutes instead of an hour, so for one firing of a 10 minute schedule (ADR 0084).
- A run that the reconcile job failed stops at its next step, because the run's status is now checked there.
- "Send test request" keeps its own 10 seconds and no retry, so a target slower than that can pass in a run and time out in a test.
- The four numbers (both time limits and both concurrency settings of ADR 0087) are environment variables for self-hosting. The Workflows limits page, the job runner page, the environment variables page and the HTTP request page describe them.
- This amends ADR 0047 (an HTTP step waits 30 seconds per try within the run's limit, and a "Don't wait" request is failed after 10 minutes) and ADR 0084 (how long a stuck run blocks its schedule).

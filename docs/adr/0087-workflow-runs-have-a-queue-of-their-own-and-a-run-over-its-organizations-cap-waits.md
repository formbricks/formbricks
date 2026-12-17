# Workflow runs have a queue of their own, and a run over its organization's cap waits

A workflow run is one background job that walks its steps (ADR 0047), and an HTTP request set to "Don't wait" is a second job. Both sat on the shared `background-jobs` queue, which by default works on one job at a time per web process. A run with slow HTTP steps could hold that slot for minutes, and response processing and webhook deliveries of every customer waited behind it. Nothing limited how many runs one organization executes at once. The open-source BullMQ we use has no limit per tenant, so that limit is ours to build.

So runs get their own queue, and an organization gets a cap:

- **A queue of its own, `workflow-runs`.** The run job (`workflow-run.process`) and the "Don't wait" job (`workflow-http-request.deliver`) move to it. Every web process starts one worker on it, outside `BULLMQ_WORKER_COUNT` and `BULLMQ_WORKER_CONCURRENCY`. The reconcile, retention and usage jobs and the Schedule trigger's tick stay on `background-jobs`.
- **The worker's concurrency is a setting per web process.** `WORKFLOW_RUN_WORKER_CONCURRENCY`, default 5, is how many of these jobs one web process works on at once. The instance's total is that number times its web processes. No number across all processes is kept in Redis.
- **A cap per organization.** `WORKFLOW_RUN_ORG_CONCURRENCY`, default 5, is how much one organization may have in progress at once. It counts the organization's runs in `running` plus its "Don't wait" requests that are being sent. One number covers both, so an organization can't get around the cap by not waiting for a slow target. Test runs and skipped firings are not counted.
- **The count is read from Postgres.** A worker that picks up a job counts the organization's rows and takes the slot in the same short transaction, under a lock per organization, so a burst that arrives at once can't slip past the cap. A run that is already `running` passes: it holds its slot through a retry or a hand-over (ADR 0088).
- **A run over the cap waits.** Its job is put back for a later check without using up one of its attempts, after 5 seconds at first and up to a minute later on. The run stays `queued` and records when it will be checked next. The Runs view and run detail say why it waits; the status in API v3 and MCP stays `queued`. A "Don't wait" request over the cap waits the same way, and its step stays "sending".
- **The cap is the fairness.** An organization at its cap has its other runs set aside, so another organization's runs pass them. Nothing else orders the queue: under the cap, runs go first come, first served, and inside one organization a newer run can take a freed slot before an older one.
- **Waiting ends after 24 hours.** The existing rule stays: a run still `queued` 24 hours after it was created fails, with an error that says it waited too long for a free slot. The sweep that puts lost runs back on the queue leaves a waiting run alone until its next check is overdue.
- **The move needs no migration.** Jobs already waiting on `background-jobs` are worked off there by any server, old or new, with the same code. New servers put new jobs on `workflow-runs`. The cap and the time limit are checked in the job, so on a new server they apply on both queues.

## Considered Options

- **Fail a run over the cap**: nothing waits and a schedule is never blocked. But a burst is the normal case for a cap, every run above it would be lost, and the author has no button to repeat one.
- **A maximum number of waiting runs**: bounds the backlog with a second number and a second error. Intake is already bounded: 300 webhook calls a minute per organization, 10,000 runs a day per Webhook workflow, 50 schedules per workspace.
- **The count in a Redis set with entries that age out** (Activepieces): exact, and a dead server's slot frees itself. But it is a second copy of what Postgres already says is running, it needs a script that works in cluster mode, and EU production's Valkey is the serverless kind that BullMQ's documentation warns about.
- **Postgres as the waiting line**, with the job added only when a slot is free: strict order and no put-back work in Redis. It changes how every run is dispatched and what the reconcile job does, "Don't wait" requests would need a second mechanism, and Twenty built this and removed it.
- **Only runs count toward the cap**: a simpler count, and a way around the cap for anyone who sets a slow call to "Don't wait".
- **A cap of their own for "Don't wait" requests**: slow calls would never hold back the organization's runs, for a second setting.
- **One total across all processes** (`setGlobalConcurrency`): a fixed number whatever the replica count. It is state in Redis that the last server to start sets, an unset variable has to remove it, and adding replicas adds no capacity. It can be added later as one more setting.
- **Oldest first inside an organization, or turns between organizations**: fairer, with a list of waiting runs or priorities and scripts of our own in the queue layer. Runs of one workflow don't depend on each other's order today.
- **A new run status, Waiting**: clearest in a filter, but every API and MCP client would have to handle a sixth status right after `skipped` was added (ADR 0084).
- **A cap per organization that plans or operators set per organization**: not in Part 3. One number applies to every organization of an instance.

## Consequences

- Job handlers can now ask for their job to be put back, later or at the front of the line, without using up an attempt. The jobs package passes the job's lock on for that.
- A custom external worker has to serve a sixth queue, `workflow-runs`. Unserved, runs stay queued and fail after 24 hours.
- An old server doesn't serve the new queue. During a rolling upgrade only the new servers work on it, and old servers keep adding runs to `background-jobs` until they are gone. The reconcile job can give one run a job on each queue; the claim on the run and on each step lets only one of them do the work. After a rollback, the old servers' reconcile job puts queued runs back on the old queue.
- The online upgrade pauses and drains `background-jobs` only. The new queue is outside it, like the four other queues of their own.
- A waiting job is picked up and put back once per delay. A very long line for one organization is steady work for Redis and Postgres, which is why the delay grows to a minute.
- A scheduled run that waits blocks its schedule, and each firing in between is a skipped row (ADR 0084): up to 144 a day for one workflow.
- A run or a "Don't wait" request whose server died holds its slot until it is failed, 7 to 10 minutes by default (ADR 0088).
- Each slot uses database connections of its web process. Five per process is the default before any load test; the numbers are tuned from the load test and from real use.
- The caps on runs are the only bound on survey invites made by workflows: one run makes 25 at most (ADR 0080).
- This amends ADR 0047: a slow HTTP target no longer holds a worker of the shared queue.

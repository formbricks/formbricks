---
status: proposed
---

# Job workers run inside the API server

In split mode the BullMQ workers, the recurring jobs and the first-admin setup-token print start in the API server, not in Next.js and not in a process of their own. The job handlers are backend code that shares the database pool, the cache and the request-free services with the API, and a third process would add another heap and another pool to split inside one container. Keeping the workers where they are relative to the API also keeps this project to one change: who answers HTTP.

## Considered Options

- **A separate worker process in the container**: deferred. It isolates a slow job from request latency, but it is a change to how jobs run, with its own sizing and failure modes. `BULLMQ_EXTERNAL_WORKER_ENABLED` already lets an operator run workers elsewhere.
- **Workers stay in Next.js**: rejected. The handlers would keep the backend tied to the page framework, and a page-only deployment later would still carry them.

## Consequences

- Next.js's start-up hook starts only tracing and Sentry in split mode. Otherwise jobs would run twice and the setup token would print twice.
- Queue metrics come from the API server process.
- Shutdown stops accepting requests, drains HTTP, stops the workers, then stops Next.js.
- A job has no request. Code that a job reaches must not ask for the client address or the request metadata. A read of the client address rejects there. An audit event is still recorded, with unknown request metadata and no address made up for it.

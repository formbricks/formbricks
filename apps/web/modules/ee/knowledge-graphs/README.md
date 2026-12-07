# Dataset context delivery

Graph edits and assignments commit their desired delivery metadata in PostgreSQL. Saving never calls
Hub. The recurring `taxonomy-context.deliver` job uses its own queue, starts after release activation,
and retries independently of taxonomy classification or its automation setting.

Hub consumes its last complete applied snapshot, or explicit empty context (`None/0`) before the first
successful delivery. A failed delivery does not pause classification, Refresh, or discovery. Hub can
already have accepted a snapshot when its acknowledgement is lost; retrying the same configuration is
idempotent. Formbricks' `appliedVersion` records the last acknowledgement it received.

The source triggers enqueue dataset creation, graph reassignment and graph revisions in their source
transaction. Detached datasets retain their graph. A separate backfill covers existing datasets.
The Prisma model uses a database-generated correlation identifier because these producers do not pass
through Prisma. The migration also restores that default and its checks on a Prisma-created schema.

The worker claims under organization, dataset and receipt locks, reads the immutable graph revision,
then commits before HTTP. Its acknowledgement must match the dispatched dataset, configuration,
graph, revision, document and canonical hash. A live lease token fences acknowledgement and failure;
an expired worker cannot update state even before another worker takes over. An older delivery may
acknowledge its own snapshot while a newer desired revision remains pending. Its failure never adds
backoff to that newer configuration.

The current processing limits are:

| Limit                                         | Value                                                       |
| --------------------------------------------- | ----------------------------------------------------------- |
| Tick interval                                 | 5 seconds                                                   |
| Deliveries per tick                           | 20                                                          |
| Concurrent HTTP requests                      | 4                                                           |
| Lease                                         | 60 seconds                                                  |
| Complete HTTP deadline, including SDK retries | 15 seconds                                                  |
| Budget for starting more work                 | 45 seconds                                                  |
| Repair scan                                   | 100 metadata rows; up to 4 repair candidates                |
| Failure delays                                | 1, 2, 4, then 5 minutes; a later valid `Retry-After` wins   |
| Acknowledgement byte limit                    | 2 MiB, allowing Hub to HTML-escape a valid 256 KiB document |

The persisted repair cursor advances through dataset IDs and wraps at the end. It detects missing or
stale receipts without scanning every dataset on each tick. Claiming always rechecks the current
source under its parent locks, so an old inventory page cannot overwrite a newer configuration.
The pending-work index is partial and belongs to SQL; Prisma cannot represent its predicate.

Both delay-seconds and IMF-fixdate `Retry-After` values survive the SDK request lifetime in the durable
retry time. The accepted date grammar and exact UTC round trip match the SDK: ISO timestamps,
obsolete formats, impossible calendar dates and unrepresentable dates are ignored. Invalid, past or
shorter hints do not shorten local backoff. Retry timing belongs to the
failed desired configuration: an old in-flight failure does not delay a newer revision, and a new
source revision clears the previous revision's cooldown. Delivery retries continue until acknowledged.
Numeric hints must also produce a UTC year from 1 through 9999 so that the persisted time reads back
as a valid Prisma date; extended-year delays fall back to local backoff.

Failures log dataset/organization and dispatched/desired/applied graph identities and revisions,
correlation ID, failure category, attempt count and next retry time. Answer text, graph content,
upstream error bodies and credentials never enter these diagnostics. Categories distinguish missing
Hub configuration, rejected credentials, context conflicts, unavailable Hub, transport failures,
invalid source context and invalid acknowledgements.

Full Hub tenant deprovision permanently retires that context namespace, including late requests
already in flight. Create a new dataset ID for a new lifetime. Purging feedback alone retains context
configuration. Local dataset or organization deletion cascades its delivery receipt.

The worker uses the existing Hub SDK for authentication, retry policy and transport deadlines.
`modules/hub/context-response-limit.ts` bounds context responses before the SDK's retry buffering;
other Hub requests retain their existing behavior. The local request/acknowledgement validation bridges
the context operation until it is included in a published Hub SDK.

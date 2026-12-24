---
status: accepted
---

# An invite stores its status, except Expired

A survey invite gets a status column: Created, Opened, Started, Completed or Revoked. It is written in the same transaction as the timestamp that changes it, so it can never disagree with the timestamps. Expired is still read from `expiresAt` when the invite is read, because a stored Expired would need a job to write it when time passes. This replaces the "no status column" part of ADR 0092; its order of statuses and its rules for revoke and expiry still hold.

We store it now because each Link distribution lists and counts its invites by status, and a filter over five columns plus the clock gets slow on large Links.

## Considered Options

- **Keep reading status from the timestamps (ADR 0092)** and add indexes: every per-distribution count still evaluates five columns.
- **Store Expired too**: needs a background job, and the status lags behind the clock until it runs.
- **Add Sent and Delivered**: these describe an email, not the invite. Email Distribution records them on the email it sends.
- **An event table as the source of truth**: wanted later for an audit trail, but Postgres alone may not hold the volume. Left for its own project.

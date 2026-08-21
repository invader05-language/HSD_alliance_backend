# Outbox worker

Build before production startup, then run `node dist/worker-main.js` from the repository
root. For local development use `pnpm worker:dev`. A process
supervisor must restart unexpected exits; no package script or in-process top-level restart loop is
implemented.

The worker polls every second and claims one eligible event using `FOR UPDATE SKIP LOCKED`. A
`SIGINT` or `SIGTERM` stops new polling, lets the current `processNext` finish, then closes Nest.
Plan a drain window longer than the current handler latency; there is no exposed drain-status API.

Events lease for five minutes. Transient failures retry with 1/2/4/8/16-second backoff (five
attempts maximum); permanent or exhausted events are marked processed as dead letters with
`last_error`. Automation receipts make supported recruitment and activity handlers idempotent.

For investigation, use a read-only database session and preserve `id`, `request_id`, `attempts`,
`last_error`, `available_at`, `locked_at`, and `locked_by` in the incident record. There is no
supported replay/requeue CLI or API yet. Do not clear `processed_at`, change retries, or edit event
payloads manually: that could duplicate a user-visible automation. Escalate replay to a reviewed
maintenance change with a backup and an idempotency assessment.

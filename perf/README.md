# M9 performance measurement

Run these checks only against a disposable environment. Do not load test production or any
environment containing real member data. Record the exact target, git SHA, database size, machine
size, command, and result with each run.

## Public read scenario

Start an API process with a disposable database, then use a public endpoint that has representative
published data. For example:

```powershell
npx autocannon -c 500 -d 30 -j http://127.0.0.1:3001/api/v1/public/centers | Out-File perf-public-500.json -Encoding utf8
```

The JSON output includes request latency percentiles, non-2xx errors, and throughput. Keep the
same duration and concurrency for a before/after comparison. `GET /health/live` is useful only for
process smoke checks; it is not representative of a public read.

## Authenticated mutation scenario

Use a separately provisioned disposable account, a dedicated test record, its session cookie, and
a current CSRF token. Select one idempotent or explicitly resettable mutation, run it at modest
concurrency, and reset the record between runs. Do not replay a captured production cookie and do
not use a mutation that sends email, creates publication-visible data, or writes to a shared test
database.

No benchmark credentials, reset endpoint, database-pool metric, slow-query metric, worker-lag
metric, or object-store latency metric is implemented in this repository. Capture those values
from the database, worker supervisor, and object-storage platform during the run; do not infer them
from HTTP latency.

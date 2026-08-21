# Monitoring and incident response

Monitor the API process with `GET /api/v1/health/live` and database reachability with
`GET /api/v1/health/ready`. Alert separately on API 5xx rate, elevated latency, readiness failures,
PostgreSQL connections/saturation, slow queries, storage-bridge availability, ClamAV availability,
and worker process restarts.

The repository does not expose Prometheus metrics, database-pool saturation, slow-query telemetry,
worker-lag metrics, object-storage latency metrics, or an outbox dead-letter counter. Obtain those
signals from the database, supervisor, bridge, scanner, and object-storage platform. Treat missing
telemetry as an operational gap, not a healthy zero.

For an incident, preserve the API error envelope's `requestId`, correlated worker `request_id`,
release SHA, time window, and relevant platform logs. If media completion fails, the service is
designed to fail closed when its scanner or storage bridge is unavailable; restore the dependency
and retry through the supported application flow rather than bypassing the scan.

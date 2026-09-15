# Deployment

## Topology

Run the API (`node dist/main.js`) and the outbox worker
(`node dist/worker-main.js`) as separate supervised processes. The API owns HTTP traffic;
the worker owns asynchronous recruitment/activity automation. Use PostgreSQL, S3-compatible object
storage, ClamAV, and the storage bridge as separate services. Local `compose.yaml` starts only the
four infrastructure services.

## Required configuration

Set `NODE_ENV=production`, `API_HOST`, `API_PORT`, `CORS_ORIGIN`, `DATABASE_URL`, all
`OBJECT_STORAGE_*` values, `OBJECT_STORAGE_BRIDGE_TOKEN`, `MEDIA_SCANNER_URL`, and (only for an
intentional first seed) every `BOOTSTRAP_OWNER_*` value. Keep database passwords, S3 credentials,
the bridge token, and bootstrap password in a secret manager. The browser-facing client belongs in
its separate repository and must be configured to use this API's public origin.

`CORS_ORIGIN` is a single allowed origin and credentials are enabled. The API issues an HTTP-only
`hsd_session` cookie plus a readable `hsd_csrf` cookie. In production both require HTTPS (`Secure`);
state-changing authenticated requests must send `X-CSRF-Token`.

Production startup fails closed unless `CORS_ORIGIN` is an `https://` origin and
`SESSION_COOKIE_SECURE=true`. HTTP is supported only for explicitly non-production local/test
environments. The reverse proxy must redirect browser GET requests to HTTPS and must not forward
credential-bearing HTTP login requests to the API.

Password changes are validated on both the HTTP DTO and service boundary: 15-128 Unicode
characters, no initial password, common weak password, or repeated-character password. The policy
does not require an arbitrary character-class mixture; users should prefer a long unique passphrase.

## Release procedure

1. Build with the supported Node version (`>=22.19.0 <23`): `pnpm run build`.
2. Run the migration decision tree in [migration-rollback.md](migration-rollback.md); do not make a
   deploy automatic merely because a migration exists.
3. Deploy the API, wait for `GET /api/v1/health/ready` to return HTTP 200, then shift traffic.
4. Start or confirm one or more supervised workers. Check the outbox procedure before enabling a
   release that produces automation events.
5. Run the public-read smoke test and the security checks appropriate to the deployment.

`/health/live` establishes only that the API process is running. `/health/ready` additionally runs
`SELECT 1` against PostgreSQL; neither endpoint verifies the bridge, scanner, worker, queue, or
object storage.

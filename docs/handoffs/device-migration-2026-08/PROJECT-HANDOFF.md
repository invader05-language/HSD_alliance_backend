# HSD Backend Device Migration Handoff

## Snapshot

- **Audit time**: 2026-08-11 (Asia/Shanghai)
- **Repository**: `HSD_alliance_backend`
- **Current branch and HEAD**: `main` at `e09481ccf79f1d0a9fef46d6b6f1aecb4db788f3`
- **Configured upstream**: `origin/main`, URL `https://github.com/invader05-language/HSD_alliance_backend.git`
- **Local tracking state**: `main...origin/main` with no recorded ahead/behind commits. Both local `main` and its locally stored `origin/main` reference point at `e09481c`.
- **Live remote freshness**: unverified. `git ls-remote` and `git fetch --dry-run` did not return through this Mac's Git network path during the audit, so the local remote-tracking ref must not be treated as live confirmation.
- **Working tree before these handoff documents**: 12 modified tracked files, no staged files, and 7 untracked paths. See `TASK-INVENTORY.md`.
- **Status**: migration is blocked until the local changes and untracked source/configuration files are committed and pushed.

## Recovery Conclusion

**A Windows `git clone` performed now obtains only commit `e09481c`, not the current usable local work.** It omits the environment validation, quality tooling, CI workflow, test setup, project governance file, and the documentation created by this audit. It also never transfers ignored `.env`, `node_modules`, `tsconfig.build.tsbuildinfo`, Docker volumes, container images, or any database data.

After the proposed commits are pushed and the remote branch is independently verified, a Windows clone will contain all source, migrations, dependency lockfile, CI, configuration examples, tests, and handoff documents needed to rebuild the project. It will still require fresh dependency installation, a fresh local `.env`, Docker/PostgreSQL setup, and Prisma generation/migration.

## Architecture And Current Capability

- NestJS 11 modular monolith with Fastify 5, TypeScript strict mode, PostgreSQL 16, and Prisma 6.
- Startup: `src/main.ts` -> `createApp()` in `src/app.factory.ts` -> `AppModule` -> global `ConfigModule` validation in `src/config/environment.ts`; the process then listens on validated `API_HOST` and `API_PORT`.
- API prefix: `/api/v1`; Swagger UI: `/api/docs`; OpenAPI JSON: `/api/docs-json`.
- Global HTTP policy: CORS reads required `CORS_ORIGIN`; `ValidationPipe` transforms, whitelists, and rejects unknown DTO properties.
- Prisma is a global service. It disconnects on Nest shutdown. The only schema is a PostgreSQL datasource and client generator; its only migration is `20260803000000_init`, containing `SELECT 1` to establish the migration chain.
- Health checks: `GET /api/v1/health/live` is process-only; `GET /api/v1/health/ready` executes `SELECT 1` through Prisma and returns a masked `503` response when PostgreSQL is unavailable.
- There are no user, member, recruitment, content, file, or management modules; no business tables; no authentication, authorization, write endpoint, transaction, idempotency key, or audit-log implementation. Swagger has health endpoints only and no authentication scheme.

`AGENTS.md` is an implementation contract for those future capabilities, not evidence that they exist. In particular, its rules require server-derived identity, DTOs, role/resource authorization, response field whitelists, transactions and immutable audit records for high-risk state changes, and idempotency/unique constraints for retryable writes.

## Privacy And Security Boundary

- **Implemented**: configuration validation requires `DATABASE_URL` and validates `NODE_ENV`, nonblank host/origin, and port range; readiness intentionally hides database credentials and endpoint details. Unit/integration tests assert that masking behavior.
- **Not yet implemented**: accounts, passwords, tokens, roles, object storage, personally identifiable data, public/private projections, audit records, file access logs, business writes, and their authorization or privacy controls.
- **Local sensitive material**: an ignored `.env` exists. Its contents were not copied into this handoff. Treat it as local configuration and recreate it on Windows from `.env.example` with machine-appropriate values. The committed sample and CI use development-only PostgreSQL credentials; they are not production secrets.
- **Secret scan**: no private-key or common token pattern was found in the reviewed repository files. This does not prove that ignored local configuration or external services contain no credentials.

## Toolchain, Ports, And Environment

| Item | Project requirement | Mac audit result | Windows implication |
| --- | --- | --- | --- |
| Node.js | `>=22.0.0` | `v22.16.0` | Install Node 22 or later. |
| pnpm | `10.33.0` via `packageManager` | global `11.16.0`; Corepack `0.32.0` | Use `corepack pnpm@10.33.0`, not the global pnpm version. |
| Docker/Compose | Docker Engine/Desktop plus Compose | CLI `29.6.1` and Compose `5.3.1`; daemon unavailable | Start Docker Desktop before database commands. |
| PostgreSQL | Compose image `postgres:16-alpine` | `psql` absent; no daemon connection | Docker is sufficient for the documented baseline. |
| API port | `127.0.0.1:3001` | no listener | Keep loopback default; use `0.0.0.0` only for deliberate LAN/mobile testing. |
| PostgreSQL port | `127.0.0.1:5433` -> container `5432` | no listener | Avoid a local port conflict or update Compose and `.env` together. |
| CORS | `CORS_ORIGIN` required | sample is `http://localhost:3000` | Set to the actual frontend origin. |

Required local variables are `NODE_ENV`, `API_HOST`, `API_PORT`, `CORS_ORIGIN`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `DATABASE_URL`. The validator supplies defaults only for `NODE_ENV`, `API_HOST`, `API_PORT`, and `CORS_ORIGIN`; `DATABASE_URL` is mandatory.

The Compose file declares named volume `hsd_postgres_data`. That data, if it exists, is local Docker state and cannot be transferred by Git. The Docker daemon was unavailable, so whether this Mac currently has a volume or database data is **unverified**. Do not assume it is empty or backed up.

## Tests, Build, And CI

| Check | Command | Actual audit result |
| --- | --- | --- |
| Whitespace/error marker check | `git diff --check e09481c` | **passed** (exit 0). |
| Lint | `corepack pnpm@10.33.0 run lint` | **not run**: read-only audit scope; no claim of passing. |
| Formatting check | `corepack pnpm@10.33.0 run format:check` | **not run**: read-only audit scope. Do not use `format`, which writes files. |
| Type check | `corepack pnpm@10.33.0 run typecheck` | **not run**: read-only audit scope. |
| Unit tests | `corepack pnpm@10.33.0 run test:unit` | **not run**: read-only audit scope. |
| Integration tests | `corepack pnpm@10.33.0 run test:integration` | **not run**: Docker daemon unavailable and audit scope forbids setup changes. |
| Build | `corepack pnpm@10.33.0 run build` | **not run**: it writes `dist/`; audit scope forbids generated output. |
| Migration status | `corepack pnpm@10.33.0 run db:status` | **not run**: PostgreSQL unavailable. |

The untracked workflow `.github/workflows/ci.yml` installs pnpm `10.33.0`, uses Node 22 and a PostgreSQL 16 service, generates Prisma, deploys migrations, then runs lint, formatting, typecheck, all tests, and build. It will not run on GitHub until it is tracked and pushed.

### Test Database Gap (P1)

`compose.yaml` creates database `hsd`; `test/setup.ts` defaults `DATABASE_URL` to database `hsd_test` on port 5433. Unless the test database is explicitly created or `DATABASE_URL` is supplied for test execution, a fresh local Windows Compose setup will not automatically satisfy the integration-test connection. CI avoids the gap by providing `DATABASE_URL` for `hsd` on port 5432. Resolve and test this deliberately before claiming the documented local test flow works.

## Migration Actions Before Leaving Mac

### P0: preserve code and evidence

1. Review the exact 12-file diff and the original untracked paths in `TASK-INVENTORY.md`; ensure no unrelated local work has appeared.
2. Commit using the three scoped commits proposed there, including the three handoff documents generated by this audit.
3. Push the commits to `origin/main` (or a reviewed migration branch), then verify the remote SHA from an authenticated Git client or GitHub UI. A clone is not recoverable until this step succeeds.

### P1: establish a reproducible baseline

1. Start Docker and determine whether `hsd_postgres_data` contains data that must be retained. If it matters, export/backup it outside the repository and record the recovery method; do not put database dumps or real data in Git.
2. Resolve the `hsd`/`hsd_test` integration-test database mismatch and document the chosen approach. Then run the listed quality, test, build, and migration checks after the work is committed.
3. Confirm the pushed GitHub Actions workflow result. Local `origin/main` equality is not a substitute for remote CI.

### P2: improve future handoffs

1. Add a documented test database lifecycle once the P1 decision is made.
2. Add a non-secret environment/operations checklist as business modules, object storage, authentication, and deployment are introduced.
3. For every future business module, implement the `AGENTS.md` privacy, authorization, transaction, idempotency, audit, migration, Swagger, and test requirements together rather than treating them as follow-up work.

## Windows Receiver: First Three Actions And Completion Criteria

1. Clone the verified pushed branch, inspect `git status --short --branch`, and compare `git rev-parse HEAD` with the documented pushed SHA. **Complete** only when the clone has no unexpected changes and includes `AGENTS.md`, `.github/workflows/ci.yml`, `src/config/environment.ts`, `test/setup.ts`, and this handoff directory.
2. Install Node 22, activate pnpm 10.33.0 through Corepack, run the frozen install, copy `.env.example` to `.env`, start Docker Desktop/PostgreSQL, generate Prisma, and deploy migrations. **Complete** only when the database healthcheck is healthy and `db:status` reports the migration chain as applied.
3. Resolve/apply the test database decision, then run lint, format check, typecheck, unit tests, integration tests, and build; inspect the GitHub Actions run for the pushed SHA. **Complete** only when all local checks and CI are green, or each remaining failure is recorded with an owner and next action.

See `WINDOWS-BOOTSTRAP.md` for commands and `TASK-INVENTORY.md` for commit boundaries.

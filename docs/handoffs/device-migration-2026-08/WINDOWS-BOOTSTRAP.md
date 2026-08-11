# Windows Bootstrap: HSD Alliance Backend

## Preconditions

- Confirm the pushed branch/commit SHA with the Mac handoff owner before cloning. A clone of the currently confirmed remote baseline `e09481c` is incomplete.
- Install Git, Node.js 22 or later, and Docker Desktop with the Compose plugin. GitHub Actions uses Node 22 and pnpm 10.33.0.
- Do not copy `.env`, `node_modules`, Docker volumes, or database dumps from the Mac unless a separately approved data-recovery procedure requires it. They are not version-controlled source.

## Clone And Integrity Check

In PowerShell:

```powershell
git clone https://github.com/invader05-language/HSD_alliance_backend.git
Set-Location HSD_alliance_backend
git status --short --branch
git rev-parse HEAD
git log --oneline --decorate -3
Get-ChildItem AGENTS.md, .github/workflows/ci.yml, src/config/environment.ts, test/setup.ts
Get-ChildItem docs/handoffs/device-migration-2026-08
```

Completion criteria:

- The target SHA is the verified pushed SHA, not merely `e09481c`.
- `git status --short --branch` is clean after clone.
- All files named above exist. Their absence means the source changes were not pushed and Windows must not continue from that clone.

## Install And Local Configuration

```powershell
corepack enable
corepack pnpm@10.33.0 install --frozen-lockfile
Copy-Item .env.example .env
```

Set values in `.env` only for the local machine. The expected baseline is:

```dotenv
NODE_ENV=development
API_HOST=127.0.0.1
API_PORT=3001
CORS_ORIGIN=http://localhost:3000
POSTGRES_DB=hsd
POSTGRES_USER=hsd
POSTGRES_PASSWORD=hsd_local_password
DATABASE_URL=postgresql://hsd:hsd_local_password@localhost:5433/hsd?schema=public
```

The sample password is strictly local-development material. Replace all credentials and connection settings in any shared, staging, or production deployment. Keep `API_HOST=127.0.0.1` unless LAN/mobile access is intentional and protected.

## Start PostgreSQL And Prisma

Start Docker Desktop and wait until it is running, then execute:

```powershell
corepack pnpm@10.33.0 run db:up
docker compose ps
corepack pnpm@10.33.0 run db:generate
corepack pnpm@10.33.0 run db:migrate
corepack pnpm@10.33.0 run db:status
```

Expected baseline:

- Docker reports the `postgres` service healthy.
- PostgreSQL is reachable only at `127.0.0.1:5433` from the host.
- Prisma applies/recognizes `20260803000000_init`.
- The named Docker volume `hsd_postgres_data` is new Windows-local data and is not a replacement for any Mac data backup.

## Test Database Decision Required

Before integration tests, address this known gap: Compose creates `hsd`, while `test/setup.ts` supplies `hsd_test` unless `DATABASE_URL` is already present.

Choose and record one approach before claiming fresh-clone integration tests work:

1. Create and migrate a separate `hsd_test` database, then run tests with its `DATABASE_URL`.
2. Pass an explicit test `DATABASE_URL` for the Compose-created `hsd` database, accepting that test data shares the development database only if the tests are known to be non-destructive.
3. Make a reviewed source/configuration change that creates and migrates an isolated test database automatically, then update this handoff and CI/local instructions.

Do not choose option 2 for future write tests without isolation.

## Verification Sequence

After resolving the test database decision, run:

```powershell
corepack pnpm@10.33.0 run lint
corepack pnpm@10.33.0 run format:check
corepack pnpm@10.33.0 run typecheck
corepack pnpm@10.33.0 run test:unit
corepack pnpm@10.33.0 run test:integration
corepack pnpm@10.33.0 run build
```

Then start and inspect the baseline API:

```powershell
corepack pnpm@10.33.0 run start
# In another PowerShell window:
Invoke-RestMethod http://127.0.0.1:3001/api/v1/health/live
Invoke-RestMethod http://127.0.0.1:3001/api/v1/health/ready
Start-Process http://127.0.0.1:3001/api/docs
```

Expected health responses are `status: ok, service: hsd-api` for liveness and `status: ready, database: up` for readiness. Swagger is at `/api/docs`; OpenAPI JSON is at `/api/docs-json`.

The Mac audit did not run the pnpm checks, tests, migrations, build, or live API due to its read-only scope and unavailable Docker daemon. Therefore the first Windows owner must capture fresh results rather than relying on historical artifacts.

## First Three Actions

1. Verify clone completeness and SHA using the first section. Stop and report if any handoff/CI/config file is absent.
2. Recreate dependencies and local infrastructure using the second and third sections. Stop and report if Docker or Prisma cannot reach the database.
3. Resolve the test database gap, run the full verification sequence, and confirm the GitHub Actions run attached to the pushed SHA. Completion is all checks green or every failure explicitly assigned with evidence.

# HSD API

## 团队开发入口

前后端统一使用 `main`（稳定发布源）与 `develop`（开发和联调入口）。个人分支从 `develop` 创建，普通任务 PR 回 `develop`。统一验收完成前，若远程尚无 `develop`，请联系维护者，不能从旧 main 自行选择基线。

请先阅读 [开发环境与入组交接](docs/handoffs/development-onboarding.md)、[分支与发布约定](docs/handoffs/team-workflow.md)、[固定生产源码锚点](docs/handoffs/production-source-baseline.json)。main HEAD 不代表已上线；合并不隐含生产发布。

For production deployment, recovery, worker, monitoring, and data-lifecycle procedures, start
with the repository [operations runbooks](docs/runbooks/README.md). The local Compose file
provides infrastructure only; the API and worker are independently supervised processes.

This is the NestJS/Fastify API for 白云 HSD 开发者部落. It is a modular monolith using PostgreSQL and Prisma. The public web site is separate from this service; all API paths start with `/api/v1` and the interactive contract is at `/api/docs`.

## Local database and migrations

1. Copy the repository `.env.example` to `.env` and set local PostgreSQL values.
2. Start PostgreSQL from the repository root: `pnpm db:up`.
3. Generate Prisma and apply migrations: `pnpm db:generate` then `pnpm db:migrate`.
4. Apply deterministic initial data: `pnpm db:seed`.
5. Start the API: `pnpm dev`.

`db:seed` creates only the four stable centers: `baize-development`, `new-media`, `tuowei-planning`, and `talent-development`. It is safe to run repeatedly and never creates the retired `baize` slug.

## First owner bootstrap

There is no public self-registration endpoint. Administrators create/import student accounts, with the student ID as the initial login name.

To create the first owner, set all of these before running the seed command: `BOOTSTRAP_OWNER_STUDENT_ID`, `BOOTSTRAP_OWNER_NAME`, `BOOTSTRAP_OWNER_GRADE`, and `BOOTSTRAP_OWNER_CLASS_NAME`. The script otherwise creates no owner. In local development the omitted bootstrap password uses the initial password `hsd1314` and sets `mustChangePassword`; the owner must change it on first login. In production, `BOOTSTRAP_OWNER_PASSWORD` must be explicitly set and cannot be `hsd1314`.

The seed command never prints a password or password hash, and repeat runs do not overwrite an existing owner's person data or credentials.

## Sessions and security

Login creates an HTTP-only `hsd_session` cookie. The login and password-change responses include a CSRF token; clients must send it as `X-CSRF-Token` for state-changing authenticated requests. Five failed logins lock an account for 30 minutes. Use HTTPS, a production-specific database password, a restrictive `CORS_ORIGIN`, secure backups, and a separate least-privileged production database account before deployment.

## Verification

`pnpm test` starts a uniquely named, loopback-only disposable PostgreSQL container for each run, migrates it, and removes only that container in `finally`. Docker is therefore required. The runner refuses Node versions below 22.19 and refuses to remove names outside its `hsd-test-<uuid>` ownership pattern. It keeps the database name `hsd_test` inside the owned container so test-level safety guards remain effective. Run it with the supported Node installation in PowerShell:

```powershell
$node219='C:\Users\EDY\scoop\apps\nvs\current\nodejs\node\22.19.0\x64\node.exe'
$node219Bin=Split-Path $node219
$env:PATH="$node219Bin;$env:PATH"
$pnpmCjs='C:\Users\EDY\AppData\Local\pnpm\store\v11\links\@\pnpm\10.33.0\9db61cf12ef3efeb928500fc0cea6798f97030943064cdb35a0b02733e138f2e\node_modules\pnpm\bin\pnpm.cjs'
& $node219 $pnpmCjs test
& $node219 $pnpmCjs test:contract
& $node219 $pnpmCjs worker:verify
```

`worker:verify` migrates its own container, starts the real worker process, proves a polling cycle produces one receipt and one draft for a single event without replay, and requires an exit code of zero after `SIGTERM`.

Other useful checks are `pnpm db:status`, `pnpm build`, and `pnpm db:seed`.

## Phase 2 recruitment API

### Canonical center slugs

Recruitment uses only the canonical center slugs `baize-development`, `new-media`, `tuowei-planning`, and `talent-development`. The retired `baize` slug is not accepted or seeded.

### No public registration

There is no public registration route. Administrators provision accounts before applicants sign in. Authenticated applicants discover the server-selected current batch at `GET /api/v1/recruitment/current` and use only their own application routes.

### Baize at any preference rank

Baize may be selected as the first, second, or third preference. If Baize appears at any rank, the application must include exactly one Baize direction: 鸿蒙开发, 后端架构, 大模型 AIGC, UI/UX 设计, or 嵌入式开发. A direction is rejected when Baize is absent.

### Lifecycle ownership

Only an owner can create or update recruitment batches and execute publish, open-now, pause, resume, close, or reopen commands. These mutations require the session cookie, `X-CSRF-Token`, and the expected aggregate version. The archive capability remains unavailable until terminal result publication exists in Phase 3.

### First-choice administrator scope

A center administrator can list, read, and export only applications whose first preference is the administrator's live `adminCenterId`; a supplied `firstChoiceCenterId` cannot widen that scope. Owners may omit the filter to read every first-choice group or select one group explicitly. List and CSV export share keyword, first-choice, status, and submitted-time ordering filters. The CSV contains only the authorized nine-column roster and neutralizes spreadsheet formulas.

### Phase 2 migrations and tests

Use a separate `hsd_test` database. In PowerShell:

```powershell
pnpm db:up
pnpm db:generate
pnpm db:migrate
$env:TEST_DATABASE_URL='postgresql://hsd:hsd_local_password@127.0.0.1:5433/hsd_test?schema=public'
pnpm test -- test/recruitment.e2e-spec.ts test/recruitment-contract-spec.ts
pnpm test:contract:phase2
pnpm build
```

Authenticated state-changing endpoints require the `hsd_session` cookie and `X-CSRF-Token`. API failures use `{ code, message, requestId, fieldErrors? }`; the complete executable contract is available at `/api/docs` and `/api/docs-json`.

### Phase 2 boundary

Phase 2 stores durable applications and manages batch availability. It does not admit applicants, change member status or center membership, score interviews, recommend adjustments, or publish results; those decisions belong to Phase 3.

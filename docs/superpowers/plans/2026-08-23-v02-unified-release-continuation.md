# HSD v02 Unified Release Continuation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Do not use subagents unless the user explicitly authorizes them later.

**Goal:** Resume the accepted HSD v02 unified release from the blocked Prisma generation gate, produce exactly one backend PR and one frontend PR, and complete the guarded production deployment, data import, verification, and handoff.

**Architecture:** Keep all four feature worktrees as immutable sources, finish the two uncommitted member-enrichment branches locally, then cherry-pick both feature histories into fresh backend and frontend integration worktrees created from the verified remote `main` SHAs. Generate the integrated OpenAPI contract and frontend API Client once, merge backend before frontend, then perform the project-lead data gate, backup/restore drill, backend migrations, approved data writes, frontend deployment, and unified online verification in that order.

**Tech Stack:** NestJS 11, Fastify, Prisma 6.19, PostgreSQL 16, Nuxt 4, Vue 3, Pinia, Vitest 4, Playwright, Node.js 22.20.0, pnpm 10.33.0, GitHub, MinIO/S3, systemd, Nginx.

**Spec:** `C:\Users\EDY\.codex\worktrees\member-enrichment-backend\docs\superpowers\plans\2026-08-22-v02-unified-integration-release.md`, `C:\Users\EDY\.codex\worktrees\member-enrichment-backend\docs\superpowers\plans\2026-08-22-v02-unified-integration-release-execution-prompt.md`, and `C:\Users\EDY\Desktop\HSD联盟平台工作交接文档-2026-08-22.md`.

## Current Checkpoint

- Unified Task 1 is complete. Backend remote `main` was `f2bd895493e50bc3b549669c367cffad926e1d55`; frontend remote `main` was `71cc132d019aed0c6d62c234c7cb61863ee3468b`.
- The source inventory is stored outside Git at `C:\Users\EDY\.codex\run-state\hsd-v02-source-inventory-20260822.json`.
- Member-enrichment backend focused and full tests each completed with 66 test files and 474 tests passing.
- Unified Task 2 is incomplete because exact `pnpm db:generate` still fails with Windows `EPERM` while PID `27740` has the worktree Prisma query engine loaded and listens on `127.0.0.1:3012`.
- The user explicitly authorized stopping PID `27740`, but requested this full plan before execution.
- No source branch has been pushed. No member-enrichment commit, integration branch, PR, merge, production migration, data write, or deployment has occurred.

## Global Constraints

- The 2026-08-22 unified integration plan remains the single business and acceptance authority. This continuation plan only resumes it from the current checkpoint.
- Use Node.js `22.20.0` from `C:\Users\EDY\.codex\runtimes\node-v22.20.0-win-x64`; do not use default Node 22.17 or bundled Node 24.
- Do not edit `C:\Users\EDY\Desktop\web`.
- Do not use `git add .`, force-push, reset, checkout-overwrite, recursive cleanup, or worktree overwrite.
- Never commit `.tmp`, `.tmp-uat-real.env`, `.tmp-uat-logs`, manifests, Excel files, member images, certificates, dumps, passwords, cookies, tokens, SSH keys, or server environment files.
- Preserve `member-enrichment-frontend\pnpm-workspace.yaml` unstaged unless its focused diff is proven necessary and the user explicitly approves inclusion.
- Push exactly `codex/v02-unified-backend-20260822` and `codex/v02-unified-frontend-20260822`. Do not push the four source branches.
- A completed green backend full suite is required before backend commit, PR, merge, and production deployment. A running or interrupted test is not a pass.
- Production must remain IP + HTTP with `NODE_ENV=production` and `SESSION_COOKIE_SECURE=false`. Do not weaken CSRF, HttpOnly, SameSite, Argon2, rate limiting, media scanning, or private storage.
- Production must move from 42 to 44 migrations in deterministic order: `20260822000100_honor_date_precision`, then `20260822000200_project_scoped_leadership`.
- Any historical `PROJECT_LEAD` row without an explicit authoritative project mapping stops the production release.

---

### Task 1: Release the Prisma engine lock safely

**Files/Processes:**
- Inspect: PID `27740`, `127.0.0.1:3012`, and the member-enrichment backend Prisma query-engine module.
- Stop: only the verified member-enrichment backend PID that loads the worktree engine.
- Preserve: every other Node process, Docker container, database, worktree, and source file.

**Interfaces:**
- Consumes: user authorization to stop the obsolete local UAT backend.
- Produces: an unlocked Prisma engine without changing tracked files or production state.

- [ ] **Step 1: Revalidate the exact stop target immediately before stopping**

Run from `C:\Users\EDY\.codex\worktrees\member-enrichment-backend`:

```powershell
$targetPid = 27740
$target = Get-CimInstance Win32_Process -Filter "ProcessId = $targetPid"
$listener = Get-NetTCPConnection -LocalPort 3012 -ErrorAction SilentlyContinue
$target | Select-Object ProcessId, ParentProcessId, Name, CommandLine
$listener | Select-Object LocalAddress, LocalPort, State, OwningProcess
```

Proceed only if the process is `node.exe`, its command is `dist/main.js`, port 3012 belongs to the same PID, and its loaded Prisma module is under `C:\Users\EDY\.codex\worktrees\member-enrichment-backend`. If the PID was reused or the facts differ, stop and re-identify the holder rather than killing by stale PID.

- [ ] **Step 2: Stop only the verified UAT process**

```powershell
Stop-Process -Id 27740
```

Do not use `-Force` unless the normal stop does not exit and the process identity has been revalidated.

- [ ] **Step 3: Prove the lock and listener are gone**

```powershell
Get-Process -Id 27740 -ErrorAction SilentlyContinue
Get-NetTCPConnection -LocalPort 3012 -ErrorAction SilentlyContinue
```

Enumerate Node modules and require that no process loads the exact member-enrichment backend `query_engine-windows.dll.node`. Do not delete the target DLL or stale temp DLLs as a first-line fix.

- [ ] **Step 4: Restore the normal generated client**

```powershell
$runtime = 'C:\Users\EDY\.codex\runtimes\node-v22.20.0-win-x64'
$env:PATH = "$runtime;$env:PATH"
node --version
pnpm --version
pnpm db:generate
```

Expected: Node `v22.20.0`, pnpm `10.33.0`, and Prisma Client generated with the normal engine. The earlier diagnostic `--no-engine` run is not accepted as this gate.

---

### Task 2: Finish and commit member-enrichment backend locally

**Files:**
- Modify/Create: the currently changed member-enrichment backend source, migration, tests, OpenAPI snapshot, runbooks, and release-plan documents.
- Exclude: `.tmp/**` and every private import artifact.

**Interfaces:**
- Consumes: unlocked, normally generated Prisma Client and accepted UAT behavior.
- Produces: a clean local member-enrichment backend commit series above `f2bd895493e50bc3b549669c367cffad926e1d55`.

- [ ] **Step 1: Complete the remaining backend validation gates**

```powershell
$runtime = 'C:\Users\EDY\.codex\runtimes\node-v22.20.0-win-x64'
$env:PATH = "$runtime;$env:PATH"
pnpm exec prisma validate --schema prisma/schema.prisma
pnpm export:openapi
pnpm build
git diff --check
pnpm test
```

Require the full test process to exit normally with zero failures. Re-run the full suite after normal Prisma generation because the diagnostic `--no-engine` generation changed ignored runtime artifacts.

- [ ] **Step 2: Review every backend change and generated contract**

```powershell
git status --porcelain=v1 -uall
git diff --stat
git diff -- package.json prisma/schema.prisma src test scripts docs
```

Confirm the production runbook covers Tang Junjie duplicate checks, OWNER-only creation, `plan`, `dry-run`, `apply`, `verify`, rollback, expected database `hsd`, backup/hash gates, snapshot conflicts, masked credentials, and batch-only rollback.

- [ ] **Step 3: Stage only exact backend files**

```powershell
git add package.json
git add prisma/schema.prisma prisma/migrations/20260822000100_honor_date_precision/migration.sql
git add src/common/openapi/phase-one-response.dto.ts
git add src/honors/dto/honor-response.dto.ts src/honors/honor-date.ts src/honors/honors.service.ts
git add src/members/members.service.ts src/members/public-member.mapper.ts src/prisma/member-profile-enrichment.ts
git add scripts/member-profile-enrichment.ts
git add test/honors.e2e-spec.ts test/honor-date-precision-spec.ts test/member-profile-enrichment-spec.ts
git add docs/contracts/openapi.snapshot.json
git add docs/runbooks/README.md docs/runbooks/production-member-profile-enrichment.md
git add docs/superpowers/plans/2026-08-22-member-enrichment-production-release.md
git add docs/superpowers/plans/2026-08-22-v02-unified-integration-release.md
git add docs/superpowers/plans/2026-08-22-v02-unified-integration-release-execution-prompt.md
git add docs/superpowers/plans/2026-08-23-v02-unified-release-continuation.md
git diff --cached --check
git status --short
```

Inspect `git diff --cached --name-only` and reject the commit if any private or temporary path appears.

- [ ] **Step 4: Commit without pushing the source branch**

```powershell
git commit -m "feat: enrich public member profiles"
git log --oneline f2bd895493e50bc3b549669c367cffad926e1d55..HEAD
git status --short
```

Record every new commit SHA for ordered cherry-pick. Do not push `codex/member-enrichment-backend-20260822`.

---

### Task 3: Finish and commit member-enrichment frontend locally

**Files:**
- Modify: accepted public member directory/detail/honor UI, styles, API Client snapshot/generated types, and tests.
- Exclude: `.tmp-uat-real.env`, `.tmp-uat-logs/**`, and `pnpm-workspace.yaml`.

**Interfaces:**
- Consumes: accepted UAT and member-enrichment backend contract.
- Produces: a clean local frontend commit series above `71cc132d019aed0c6d62c234c7cb61863ee3468b`.

- [ ] **Step 1: Revalidate the frontend change scope**

```powershell
git status --porcelain=v1 -uall
git diff --check
git diff -- app/components/OrganizationLeadershipPanel.vue pnpm-workspace.yaml
```

`OrganizationLeadershipPanel.vue` may be included only if its diff is part of the accepted member projection/avatar behavior. If it contains unrelated position-management work, stop and preserve it unstaged for the dedicated position commits. Keep `pnpm-workspace.yaml` unstaged.

- [ ] **Step 2: Run all frontend gates with Node 22.20**

```powershell
$runtime = 'C:\Users\EDY\.codex\runtimes\node-v22.20.0-win-x64'
$env:PATH = "$runtime;$env:PATH"
pnpm test:unit
pnpm typecheck
pnpm build
pnpm test:e2e:real
git diff --check
```

Require every command to exit zero. Real-stack E2E evidence must not be replaced with Mock results.

- [ ] **Step 3: Stage only accepted frontend feature paths**

Stage the accepted member-enrichment files explicitly:

```powershell
git add app/assets/css/main.css app/data/people.ts
git add app/pages/about.vue app/pages/admin/honors.vue app/pages/centers/[slug].vue app/pages/index.vue
git add app/pages/member/honors.vue app/pages/people/[id].vue app/pages/people/core.vue app/pages/people/members.vue
git add app/services/honors/mock-honors.gateway.ts app/stores/public-members.ts
git add packages/api-client/openapi.snapshot.json packages/api-client/src/generated.ts
git add tests/e2e/member-honors.spec.ts tests/e2e/real-stack-smoke.spec.ts
git add tests/unit/honors-api-integration.test.ts tests/unit/public-directory.test.ts tests/unit/public-members-api-rendering.test.ts
```

If and only if Step 1 proves `OrganizationLeadershipPanel.vue` contains accepted member-enrichment rendering rather than position-management behavior, stage it separately:

```powershell
git add app/components/OrganizationLeadershipPanel.vue
```

Then run:

```powershell
git diff --cached --check
git diff --cached --name-only
git status --short
```

Reject the commit if `.tmp-uat-real.env`, `.tmp-uat-logs`, `pnpm-workspace.yaml`, credentials, or private UAT evidence is staged.

- [ ] **Step 4: Commit without pushing the source branch**

```powershell
git commit -m "feat: publish enriched member profiles"
git log --oneline 71cc132d019aed0c6d62c234c7cb61863ee3468b..HEAD
git status --short
```

Record every commit SHA for ordered cherry-pick. Do not push `codex/member-enrichment-frontend-20260822`.

---

### Task 4: Build the unified backend integration branch

**Files:**
- Create worktree: `C:\Users\EDY\.codex\worktrees\v02-unified-backend-20260822`.
- Create branch: `codex/v02-unified-backend-20260822`.
- Integrate: Task 2 commits and `4298ee46ad71572ac677071f4726fdb6899575fc`.

**Interfaces:**
- Consumes: clean local backend feature histories.
- Produces: one backend tree containing both feature sets and two ordered migrations.

- [ ] **Step 1: Reconfirm remote backend main without updating local refs**

```powershell
git ls-remote origin refs/heads/main
```

Require `f2bd895493e50bc3b549669c367cffad926e1d55`. If it changed, stop, inspect the new commits, rebase the integration design, and repeat all affected tests.

- [ ] **Step 2: Create the isolated integration worktree from the exact SHA**

After verifying the target path and branch do not already exist:

```powershell
git worktree add 'C:\Users\EDY\.codex\worktrees\v02-unified-backend-20260822' -b codex/v02-unified-backend-20260822 f2bd895493e50bc3b549669c367cffad926e1d55
```

- [ ] **Step 3: Cherry-pick member enrichment, then organization positions**

Cherry-pick the recorded Task 2 commit SHAs in original order, then:

```powershell
git cherry-pick 4298ee46ad71572ac677071f4726fdb6899575fc
```

Stop at conflicts. Do not use ours/theirs for whole files.

- [ ] **Step 4: Resolve the four backend overlaps semantically**

- `prisma/schema.prisma`: retain honor date precision/indexes and project-scoped `OrganizationPosition.projectId`, relations, constraints, and indexes.
- `src/members/members.service.ts`: retain member provisioning/public projections and organization-position core/account behavior.
- `src/common/openapi/phase-one-response.dto.ts`: retain honor fields and managed-account/project-position fields.
- `docs/contracts/openapi.snapshot.json`: remove conflict state and regenerate from integrated source; do not hand-merge JSON.

- [ ] **Step 5: Enforce deterministic migration order**

```powershell
git mv prisma/migrations/20260822000100_project_scoped_leadership prisma/migrations/20260822000200_project_scoped_leadership
```

Require both `20260822000100_honor_date_precision` and `20260822000200_project_scoped_leadership`.

- [ ] **Step 6: Generate contract and add migration-order regression coverage**

Use Node 22.20 and run:

```powershell
pnpm install --frozen-lockfile
pnpm db:generate
pnpm exec prisma validate --schema prisma/schema.prisma
pnpm export:openapi
git diff --check
```

Update the existing migration/schema test to verify both migration directories, `Honor.awardedDatePrecision`, `OrganizationPosition.projectId`, the scope check, and project/person uniqueness indexes.

- [ ] **Step 7: Run complete backend integration gates**

```powershell
pnpm test
pnpm db:verify:fresh
pnpm build
git diff --check
```

The full suite must finish normally with zero failures.

- [ ] **Step 8: Commit integration-only resolutions**

Stage exact reviewed files under `prisma`, `src`, `docs`, `test`, `scripts`, and `package.json`; inspect staged names and secrets; then:

```powershell
git commit -m "chore: integrate v02 backend features"
```

---

### Task 5: Build the unified frontend integration branch

**Files:**
- Create worktree: `C:\Users\EDY\.codex\worktrees\v02-unified-frontend-20260822`.
- Create branch: `codex/v02-unified-frontend-20260822`.
- Integrate: Task 3 commits, `ad7af8a`, and `1e47911df9701b319beea09e6a8c23ea8f42ab2f`.

**Interfaces:**
- Consumes: integrated backend OpenAPI snapshot and both frontend feature histories.
- Produces: one frontend tree with public member enrichment and OWNER position actions.

- [ ] **Step 1: Reconfirm remote frontend main**

```powershell
git ls-remote origin refs/heads/main
```

Require `71cc132d019aed0c6d62c234c7cb61863ee3468b`; otherwise stop and re-integrate against the new baseline.

- [ ] **Step 2: Create the isolated frontend worktree**

```powershell
git worktree add 'C:\Users\EDY\.codex\worktrees\v02-unified-frontend-20260822' -b codex/v02-unified-frontend-20260822 71cc132d019aed0c6d62c234c7cb61863ee3468b
```

- [ ] **Step 3: Cherry-pick in dependency order**

Cherry-pick the Task 3 commit SHAs first, verify a build, then:

```powershell
git cherry-pick ad7af8a
git cherry-pick 1e47911df9701b319beea09e6a8c23ea8f42ab2f
```

- [ ] **Step 4: Resolve frontend overlaps and regenerate**

- `app/assets/css/main.css`: retain avatar/honor styles plus admin-dialog spacing, focus, busy, and action styles.
- Copy the integrated backend `docs/contracts/openapi.snapshot.json` to `packages/api-client/openapi.snapshot.json`.
- Discard conflict edits in `packages/api-client/src/generated.ts` and regenerate it with:

```powershell
pnpm --filter @hsd/api-client generate
git diff --check
```

- [ ] **Step 5: Run focused cross-feature gates**

```powershell
pnpm exec vitest run tests/unit/public-members-api-rendering.test.ts tests/unit/admin-member-position-actions.test.ts tests/unit/organization-api-gateway.test.ts tests/unit/organization-api-stores.test.ts tests/unit/api-client-contract.test.ts
pnpm exec playwright test tests/e2e/member-honors.spec.ts tests/e2e/admin-member-position-actions.spec.ts
```

- [ ] **Step 6: Run complete frontend integration gates**

```powershell
pnpm test:unit
pnpm typecheck
pnpm build
pnpm test:e2e:real
git diff --check
```

- [ ] **Step 7: Commit integration-only resolutions**

Stage exact reviewed files under `app`, `packages/api-client`, and `tests`. Reject temporary environment/log files, then:

```powershell
git commit -m "chore: integrate v02 frontend features"
```

---

### Task 6: Review, push, open, and merge exactly two PRs

**Files/Branches:**
- Review backend: `origin/main...codex/v02-unified-backend-20260822`.
- Review frontend: `origin/main...codex/v02-unified-frontend-20260822`.

**Interfaces:**
- Consumes: clean integration branches with complete local green gates.
- Produces: merged backend main SHA followed by merged frontend main SHA.

- [ ] **Step 1: Review backend trust and migration boundaries**

Verify two-migration order, historical `PROJECT_LEAD` fail-closed behavior, scoped uniqueness, automatic core membership, no automatic admin elevation, `proofReference` privacy, importer database/backup/snapshot gates, and batch-only rollback.

- [ ] **Step 2: Review frontend permission and contract boundaries**

Verify OWNER-only mutations, project filtering/retry, busy and duplicate-submit protection, focus management, directory honor removal, detail date/title rendering, private source suppression, and generated client equality with the integrated backend snapshot.

- [ ] **Step 3: Re-run final pre-push gates and remote-main checks**

Require clean statuses, zero diff-check errors, complete backend/frontend gates, and unchanged remote main SHAs.

- [ ] **Step 4: Push only the integration branches**

```powershell
git push -u origin codex/v02-unified-backend-20260822
git push -u origin codex/v02-unified-frontend-20260822
```

- [ ] **Step 5: Create and merge backend PR first**

Use GitHub CLI against `invader05-language/HSD_alliance_backend`:

```powershell
gh pr create --repo invader05-language/HSD_alliance_backend --base main --head codex/v02-unified-backend-20260822 --title "feat: integrate v02 member and position features" --body "Integrates accepted member-profile enrichment and project-scoped organization positions. Includes two ordered migrations, regenerated OpenAPI, complete local backend gates, production migration fail-closed checks, and rollback boundaries."
gh pr view codex/v02-unified-backend-20260822 --repo invader05-language/HSD_alliance_backend --json number,url,state,headRefOid,baseRefOid
gh pr checks --repo invader05-language/HSD_alliance_backend --watch codex/v02-unified-backend-20260822
```

Require review and CI green, then merge without force and without deleting the local worktree:

```powershell
gh pr merge --repo invader05-language/HSD_alliance_backend --merge codex/v02-unified-backend-20260822
git ls-remote origin refs/heads/main
```

Record the resulting backend `main` SHA.

- [ ] **Step 6: Reconfirm frontend contract and merge frontend PR**

If the merged backend OpenAPI snapshot differs, update and regenerate the frontend client, repeat frontend gates, and push a normal follow-up commit. Then create and verify the frontend PR:

```powershell
gh pr create --repo invader05-language/HSD-web- --base main --head codex/v02-unified-frontend-20260822 --title "feat: integrate v02 member and position UI" --body "Integrates accepted public member enrichment and OWNER organization-position actions against the unified generated backend contract. Includes complete local unit, type, build, cross-feature E2E, and real-stack gates."
gh pr view codex/v02-unified-frontend-20260822 --repo invader05-language/HSD-web- --json number,url,state,headRefOid,baseRefOid
gh pr checks --repo invader05-language/HSD-web- --watch codex/v02-unified-frontend-20260822
```

Require frontend review/CI green, then:

```powershell
gh pr merge --repo invader05-language/HSD-web- --merge codex/v02-unified-frontend-20260822
git ls-remote origin refs/heads/main
```

Record the frontend `main` SHA.

---

### Task 7: Resolve the production project-lead gate

**Files/Data:**
- Read: every production row in `organization_positions` where `type='PROJECT_LEAD'`, including revoked rows.
- Create outside Git only if needed: a reviewed position-to-project mapping artifact.

**Interfaces:**
- Consumes: merged backend migration and read-only production database access.
- Produces: zero-row evidence or authoritative mappings tested on an isolated restore.

- [ ] **Step 1: Query without changing production**

Run this exact read-only SQL through the production PostgreSQL session:

```sql
SELECT id, person_id, center_id, type, appointed_at, revoked_at
FROM organization_positions
WHERE type = 'PROJECT_LEAD'::"OrganizationPositionType"
ORDER BY appointed_at, id;
```

- [ ] **Step 2: Choose the only valid path**

- Zero rows: record masked evidence and continue.
- One or more rows: stop the release and obtain an explicit project ID for each row from authoritative project/business records. Do not infer from center, title, or name.

- [ ] **Step 3: Validate the chosen migration path on a restored production snapshot**

Require both migrations to apply, 44 total migrations, valid scope constraints/indexes, and unchanged existing positions, honors, avatars, and public reads.

---

### Task 8: Back up production and deploy the unified backend

**Files/Systems:**
- Create immutable backup directory under `/var/backups/hsd/`.
- Create immutable backend release from the merged backend SHA.
- Preserve all current and historical releases.

**Interfaces:**
- Consumes: merged backend, migration-gate evidence, and production access.
- Produces: verified backup, restore drill, 44 migrations, healthy API, and healthy worker.

- [ ] **Step 1: Record the production baseline**

Record service states and WorkingDirectories, 42 migrations, 122 people/accounts, 27 core members, six projects, 11 activities, 12 galleries, 359/359 media records, Outbox pending 0, free disk space, and loopback-only internal listeners.

- [ ] **Step 2: Create and hash backup artifacts**

```bash
release_stamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup_dir="/var/backups/hsd/${release_stamp}-before-v02-unified-release"
install -d -m 700 "$backup_dir"
```

Place the full PostgreSQL dump, MinIO manifest, Nginx config, and systemd units in that directory; generate SHA-256 checksums; enforce owner-only permissions; restore the PostgreSQL dump to an isolated database and verify it. Never restore over production.

Use `/var/lib/hsd/hsd.env` without printing it, and write only into the verified backup directory:

```bash
set -a
. /var/lib/hsd/hsd.env
set +a
pg_dump "$DATABASE_URL" --format=custom --file="$backup_dir/hsd.dump"
mc alias set hsd-release "$OBJECT_STORAGE_ENDPOINT" "$OBJECT_STORAGE_ACCESS_KEY" "$OBJECT_STORAGE_SECRET_KEY" >/dev/null
mc find "hsd-release/$OBJECT_STORAGE_BUCKET" --json > "$backup_dir/minio-manifest.jsonl"
cp --preserve=all /etc/nginx/sites-available/hsd "$backup_dir/nginx-hsd"
cp --preserve=all /etc/systemd/system/hsd-api.service "$backup_dir/hsd-api.service"
cp --preserve=all /etc/systemd/system/hsd-worker.service "$backup_dir/hsd-worker.service"
cp --preserve=all /etc/systemd/system/hsd-web.service "$backup_dir/hsd-web.service"
sha256sum "$backup_dir"/* > "$backup_dir/SHA256SUMS"
chmod -R go-rwx "$backup_dir"
sha256sum -c "$backup_dir/SHA256SUMS"
```

Create and validate an isolated restore database derived from the release timestamp:

```bash
restore_db="hsd_restore_$(printf '%s' "$release_stamp" | tr -cd '0-9')"
database_base_url="${DATABASE_URL%%\?*}"
restore_database_url="${database_base_url%/*}/${restore_db}"
createdb --maintenance-db="$DATABASE_URL" "$restore_db"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$restore_database_url" "$backup_dir/hsd.dump"
DATABASE_URL="${restore_database_url}?schema=public" pnpm db:status
psql "$restore_database_url" -v ON_ERROR_STOP=1 -c 'SELECT COUNT(*) AS people FROM people; SELECT COUNT(*) AS accounts FROM accounts; SELECT COUNT(*) AS honors FROM honors; SELECT COUNT(*) AS media_assets FROM media_assets; SELECT COUNT(*) AS media_attachments FROM media_attachments;'
```

Run representative read-only API verification against an isolated process configured with `DATABASE_URL="${restore_database_url}?schema=public"` and with the worker disabled. After evidence is captured, validate that `$restore_db` starts with `hsd_restore_` before removing only that isolated drill database:

```bash
case "$restore_db" in hsd_restore_*) dropdb --maintenance-db="$DATABASE_URL" "$restore_db" ;; *) exit 1 ;; esac
```

Drop neither the production database nor production MinIO objects.

- [ ] **Step 3: Build the immutable backend release**

From the exact merged backend SHA:

```bash
backend_sha="$(git rev-parse HEAD)"
release_root="/var/www/hsd/releases/$(date -u +%Y%m%d)-${backend_sha:0:8}"
backend_release="$release_root/backend"
pnpm install --frozen-lockfile
pnpm db:generate
pnpm build
```

Build inside `$backend_release`, using the protected production environment file only at runtime. Preserve the existing backend release `/var/www/hsd/releases/20260821-f2bd895-689cd637/backend`.

- [ ] **Step 4: Apply the two migrations**

```bash
pnpm db:status
pnpm db:migrate
pnpm db:status
```

Require database name `hsd`, 42 before, 44 after, and both exact migration names.

- [ ] **Step 5: Switch API and worker together**

Point `hsd-api` and `hsd-worker` to the same immutable backend release. Restart both and require readiness 200, no restart loop, Outbox pending 0, and representative public reads.

---

### Task 9: Apply approved production member data changes

**Files/Data:**
- Create Tang Junjie through OWNER API.
- Apply accepted avatar/honor manifest through the guarded importer.

**Interfaces:**
- Consumes: healthy unified backend, verified backup/restore evidence, and masked OWNER credentials.
- Produces: 123 public members, 27 core members, approved avatars/honors, and auditable batch results.

- [ ] **Step 1: Duplicate-check and create Tang Junjie**

Require no conflicting student ID/name record and resolve exactly one Baize Development center UUID from production:

```bash
baize_center_id="$(psql "$DATABASE_URL" -Atc "SELECT id FROM centers WHERE slug = 'baize-development';")"
test -n "$baize_center_id"
test "$(printf '%s\n' "$baize_center_id" | grep -c .)" -eq 1
member_payload="$(jq -nc --arg centerId "$baize_center_id" '{name:"汤俊杰",studentId:"202302151672",grade:"2023",className:"2023级软件工程3班",identity:"formal-member",centerId:$centerId,duty:"REGULAR",baizeDirection:"BACKEND_ARCHITECTURE"}')"
```

Submit `$member_payload` to `POST http://127.0.0.1:3001/api/v1/admin/members` through a masked OWNER session. Feed the session cookie and CSRF header through protected standard input or an owner-only temporary curl config so neither appears in shell history, process arguments, logs, chat, or Git. Do not reuse a UAT UUID. Verify one Person, Account, membership, and public projection; verify zero core, position, ADMIN, and OWNER relationships.

- [ ] **Step 2: Run importer plan and dry-run**

```bash
pnpm member-enrichment plan --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
pnpm member-enrichment dry-run --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
```

Require `ok=true`, `writes=0`, accepted counts, matching avatar hashes, and a fresh `snapshotSha256`.

- [ ] **Step 3: Run guarded apply and verify**

Set shell variables from the verified command outputs without printing credentials, then run:

```bash
pnpm member-enrichment apply --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd --backup-path "$backup_path" --backup-sha256 "$backup_sha256" --snapshot-sha256 "$snapshot_sha256" --confirm APPLY_MEMBER_ENRICHMENT_20260822
pnpm member-enrichment verify --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
```

Require `status=VERIFIED`, no duplicate stable honor keys, no missing approved avatar, and no public proof/source leakage.

---

### Task 10: Deploy the unified frontend and verify both feature sets

**Files/Systems:**
- Create immutable frontend release from merged frontend SHA.
- Preserve the current frontend release for rollback.

**Interfaces:**
- Consumes: healthy backend, migrated database, and verified production data.
- Produces: one live frontend containing both accepted member enrichment and OWNER position actions.

- [ ] **Step 1: Build with current IP + HTTP origin**

```bash
frontend_sha="$(git rev-parse HEAD)"
frontend_release="/var/www/hsd/releases/$(date -u +%Y%m%d)-${frontend_sha:0:8}/frontend"
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
```

Keep production origin `http://114.132.236.244`; do not introduce HTTPS/domain configuration.

- [ ] **Step 2: Switch and verify `hsd-web`**

Restart on the immutable frontend release. Require loopback port 3000, homepage 200, no restart loop, and unchanged Nginx routing.

- [ ] **Step 3: Verify public member enrichment in a real browser**

Require 123 unique public members, 27 core members, one searchable Tang Junjie with `REGULAR/BACKEND_ARCHITECTURE`, no honors on directory cards, correct date/title on detail honors, approved avatars without 404, and no student ID/contact/`proofReference`/object-key/internal-ID leakage.

- [ ] **Step 4: Verify OWNER organization-position actions**

Use a masked OWNER session and approved disposable or transactionally reversible targets. Verify core-only, appoint/revoke center minister, alliance owner bounds, project lead for an active selected project, no ADMIN elevation, automatic core preservation/addition, no automatic core removal on revoke, demotion block with active position, and visible retry/no false success on project-list failure.

- [ ] **Step 5: Run operational regressions**

Verify homepage, centers, projects, activities, galleries, login, Dashboard, portal, logout, SSR/hydration, browser navigation, media, service logs, Outbox, and internal listener exposure.

---

### Task 11: Close the release and update the authoritative handoff

**Files:**
- Modify only after all production checks pass: `C:\Users\EDY\Desktop\HSD联盟平台工作交接文档-2026-08-22.md`.
- Archive private evidence only in the protected timestamped server report/backup directory.

**Interfaces:**
- Consumes: two merged PRs, release/migration/data/browser evidence.
- Produces: one authoritative v02 production baseline and preserved rollback assets.

- [ ] **Step 1: Record final identities and evidence separately**

Record both PR URLs/statuses, backend/frontend main SHAs, immutable release paths, previous rollback releases, both migration names, 44 migrations, backup checksums, restore drill, Tang Junjie result, enrichment counts, service states, and browser verification.

- [ ] **Step 2: Preserve factual stage separation**

Report source commits, integration tests, pushes, PRs, CI, merges, deployments, migrations, Tang Junjie creation, importer apply/verify, frontend deployment, public verification, and OWNER verification as distinct facts backed by distinct evidence.

- [ ] **Step 3: Preserve rollback assets and supersede the old plan**

Keep previous backend/frontend/static releases, database dump, MinIO manifest, and config backups. Record that importer rollback affects only imported avatars/honors. Mark the older member-only 43-migration release assumption as superseded by this 44-migration unified release.

## Stop Conditions

Stop before push/merge if a remote main changed, source changes are unexplained, generated contract/client was hand-merged, complete backend/frontend gates are not green, or private files are staged.

Stop before production migration/write if any historical `PROJECT_LEAD` lacks authoritative mapping, backup/hash/manifest/restore drill fails, database is not `hsd`, migration sequence is not 42 to 44, accepted hashes differ, Tang Junjie duplicate checks conflict, or importer plan/dry-run/snapshot gates fail.

After deployment, roll back only the affected application layer when service, media, login, public privacy, member data, or OWNER actions fail. A frontend failure never authorizes database restoration.

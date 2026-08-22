# HSD v02 Unified Integration and Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrate the accepted member-profile enrichment work and the completed organization-position UI/backend work into one backend pull request and one frontend pull request, then deploy both feature sets with safe migrations, production data gates, and unified verification.

**Architecture:** Preserve all four existing worktrees as evidence sources and create fresh integration branches from the unchanged remote `main` branches. Commit the accepted but uncommitted member-enrichment changes first, cherry-pick both feature histories into fresh integration branches, resolve only the known overlapping source files, and regenerate OpenAPI/API Client once from the integrated backend. Release the unified backend before production data writes and release the unified frontend only after backend, migrations, Tang Junjie provisioning, and member enrichment verification succeed.

**Tech Stack:** NestJS 11, Fastify, Prisma 6, PostgreSQL 16, Nuxt 4, Vue 3, Pinia, generated OpenAPI client, Vitest, Playwright, Node.js `>=22.19.0 <23`, pnpm 10.33.0, MinIO/S3, systemd, Nginx.

**Spec:** `C:\Users\EDY\Desktop\HSD联盟平台工作交接文档-2026-08-22.md`, `docs/superpowers/plans/2026-08-22-member-enrichment-production-release.md`, accepted UAT in Codex task `后端（v01发版接续） (2)`, and completed implementation in Codex task `前端（v02）`.

## Global Constraints

- Backend remote main must remain `f2bd895493e50bc3b549669c367cffad926e1d55` until integration starts; frontend remote main must remain `71cc132d019aed0c6d62c234c7cb61863ee3468b`.
- Existing member-enrichment backend worktree: `C:\Users\EDY\.codex\worktrees\member-enrichment-backend`, branch `codex/member-enrichment-backend-20260822`, uncommitted feature work.
- Existing member-enrichment frontend worktree: `C:\Users\EDY\.codex\worktrees\member-enrichment-frontend`, branch `codex/member-enrichment-frontend-20260822`, uncommitted feature work.
- Existing position backend worktree: `C:\Users\EDY\.codex\worktrees\backend-project-scoped-position-atomic-core`, clean commit `4298ee46ad71572ac677071f4726fdb6899575fc`.
- Existing position frontend worktree: `C:\Users\EDY\.codex\worktrees\frontend-member-position-actions-v2`, clean commits `ad7af8a` and `1e47911df9701b319beea09e6a8c23ea8f42ab2f`.
- None of the four feature branches currently exists on its remote. Do not push them as four competing pull requests.
- Produce exactly one unified backend PR and one unified frontend PR.
- Do not use `git add .`, force-push, reset, overwrite a worktree, or edit the dirty main workspace `C:\Users\EDY\Desktop\web`.
- Never commit `.tmp`, `.tmp-uat-real.env`, `.tmp-uat-logs`, manifests, Excel files, member images, certificates, database dumps, passwords, cookies, tokens, or server environment files.
- Treat `member-enrichment-frontend\pnpm-workspace.yaml` as pre-existing and exclude it unless a focused diff and test prove it is required.
- Use Node 22.19.0 or 22.20.0. Do not use the bundled Node 24 runtime.
- The organization-position backend full suite has not passed yet; an eight-minute run was stopped without a failed assertion. A complete green backend suite is a hard merge gate.
- Production remains IP + HTTP with `NODE_ENV=production` and the accepted temporary `SESSION_COOKIE_SECURE=false`; HTTPS is a separate project.
- The unified release adds two migrations, taking production from 42 to 44 migrations, not 43.
- The project-scoped leadership migration fails closed if any historical `PROJECT_LEAD` organization-position row exists. Read-only production mapping must be completed before migration deployment.

---

### Task 1: Freeze the four source branches and overlap inventory

**Files:**
- Read: all four worktrees listed in Global Constraints.
- Create locally outside Git: a machine-readable source inventory containing branch names, HEADs, status, and file hashes.

**Interfaces:**
- Consumes: the current four feature worktrees.
- Produces: immutable integration inputs and an exact overlap list.

- [ ] **Step 1: Verify remote bases without mutating local refs**

Run in both repositories:

```powershell
git ls-remote origin refs/heads/main
```

Expected backend SHA: `f2bd895493e50bc3b549669c367cffad926e1d55`.

Expected frontend SHA: `71cc132d019aed0c6d62c234c7cb61863ee3468b`.

- [ ] **Step 2: Record source status and commit identities**

Run in each worktree:

```powershell
git branch --show-current
git rev-parse HEAD
git status --porcelain=v1 -uall
git diff --check
```

Reject integration if the position branches are no longer clean or if unexpected files appear in either member-enrichment branch.

- [ ] **Step 3: Preserve the known overlap inventory**

Backend overlap requiring semantic resolution:

```text
docs/contracts/openapi.snapshot.json
prisma/schema.prisma
src/common/openapi/phase-one-response.dto.ts
src/members/members.service.ts
```

Frontend overlap requiring semantic resolution:

```text
app/assets/css/main.css
packages/api-client/openapi.snapshot.json
packages/api-client/src/generated.ts
```

- [ ] **Step 4: Record non-overlap feature boundaries**

Member enrichment owns honor date precision, avatar/honor importer, member public projections, public member pages, honor pages, and member-enrichment tests.

Organization positions own project-scoped leadership, position appointment/revocation services, member-position admin dialogs, project selection, position tests, and related project DTOs.

---

### Task 2: Finish and commit the accepted member-enrichment backend branch

**Files:**
- Modify/Create: current member-enrichment backend product files, migration, importer, tests, contracts, runbooks, and release plans.
- Exclude: `.tmp/**` and all private import artifacts.

**Interfaces:**
- Consumes: accepted UAT with 123 public members and 27 core members.
- Produces: one clean local member-enrichment backend commit series ready for cherry-pick.

- [ ] **Step 1: Complete the production runbook**

Create `docs/runbooks/production-member-profile-enrichment.md` and link it from `docs/runbooks/README.md`. It must cover:

```text
Tang Junjie duplicate check and OWNER-only creation
plan / dry-run / apply / verify / rollback
expected database = hsd
production backup path and SHA-256 gate
snapshot conflict gate
masked OWNER credential entry
batch-only rollback boundaries
```

- [ ] **Step 2: Run focused backend tests**

```powershell
pnpm test -- test/honors.e2e-spec.ts test/honor-date-precision-spec.ts test/member-profile-enrichment-spec.ts test/members.e2e-spec.ts
```

Expected: every focused test passes against an isolated database.

- [ ] **Step 3: Run full backend validation**

```powershell
pnpm test
pnpm db:generate
pnpm exec prisma validate --schema prisma/schema.prisma
pnpm export:openapi
pnpm build
git diff --check
```

Expected: full suite, Prisma validation, contract export, build, and diff check all pass.

- [ ] **Step 4: Stage exact member-enrichment backend files**

```powershell
git add package.json prisma/schema.prisma prisma/migrations/20260822000100_honor_date_precision
git add src/common/openapi/phase-one-response.dto.ts src/honors src/members/members.service.ts src/members/public-member.mapper.ts src/prisma/member-profile-enrichment.ts
git add scripts/member-profile-enrichment.ts docs/contracts docs/runbooks test
git add docs/superpowers/plans/2026-08-22-member-enrichment-production-release.md
git add docs/superpowers/plans/2026-08-22-v02-unified-integration-release.md
git diff --cached --check
git status --short
```

Verify no `.tmp` or private asset is staged.

- [ ] **Step 5: Commit locally without pushing**

```powershell
git commit -m "feat: enrich public member profiles"
git log -1 --oneline
git status --short
```

Expected: clean member-enrichment backend worktree and one or more local commits above `f2bd895`.

---

### Task 3: Finish and commit the accepted member-enrichment frontend branch

**Files:**
- Modify: accepted public directory, member detail, honor UI, API Client, styles, and tests.
- Exclude: `.tmp-uat-real.env`, `.tmp-uat-logs/**`, and `pnpm-workspace.yaml` by default.

**Interfaces:**
- Consumes: accepted UAT and member-enrichment backend contract.
- Produces: one clean local member-enrichment frontend commit series ready for cherry-pick.

- [ ] **Step 1: Run frontend validation with Node 22.19/22.20**

```powershell
pnpm test:unit
pnpm typecheck
pnpm build
pnpm test:e2e:real
git diff --check
```

Expected: unit tests, typecheck, build, real-stack tests, and diff check pass.

- [ ] **Step 2: Stage exact feature scopes**

```powershell
git add app packages/api-client tests
git diff --cached --check
git status --short
```

Confirm `pnpm-workspace.yaml`, `.tmp-uat-real.env`, and `.tmp-uat-logs/` are unstaged.

- [ ] **Step 3: Commit locally without pushing**

```powershell
git commit -m "feat: publish enriched member profiles"
git log -1 --oneline
git status --short
```

Expected: only the preserved pre-existing files remain unstaged; the feature commit is ready for integration.

---

### Task 4: Create and resolve the unified backend integration branch

**Files:**
- Create integration branch: `codex/v02-unified-backend-20260822` from backend `origin/main`.
- Merge: member-enrichment backend commits plus `4298ee46ad71572ac677071f4726fdb6899575fc`.
- Rename: project leadership migration to `prisma/migrations/20260822000200_project_scoped_leadership/migration.sql`.

**Interfaces:**
- Consumes: Task 2 commits and position backend commit `4298ee4`.
- Produces: one backend tree containing both schemas, services, migrations, contracts, and tests.

- [ ] **Step 1: Create a fresh isolated backend worktree**

At execution time, use `superpowers:using-git-worktrees`. Create `codex/v02-unified-backend-20260822` from the verified backend remote main; do not reuse the dirty main workspace.

- [ ] **Step 2: Cherry-pick member enrichment first**

Cherry-pick the exact Task 2 commit hashes in their original order. Run `git status --short` and stop on any conflict.

- [ ] **Step 3: Cherry-pick position backend commit**

```powershell
git cherry-pick 4298ee46ad71572ac677071f4726fdb6899575fc
```

Resolve the four known backend conflicts semantically:

- `prisma/schema.prisma`: retain both `HonorDatePrecision`/honor index changes and project-scoped `OrganizationPosition.projectId` constraints/indexes.
- `src/members/members.service.ts`: retain both member provisioning/public-profile changes and organization-position account/core behavior.
- `src/common/openapi/phase-one-response.dto.ts`: retain both honor response additions and managed account/project-position response additions.
- `docs/contracts/openapi.snapshot.json`: do not hand-merge generated JSON; regenerate after source conflicts are resolved.

- [ ] **Step 4: Give migrations an explicit deterministic order**

The final migration directories must be:

```text
20260822000100_honor_date_precision
20260822000200_project_scoped_leadership
```

Rename the project migration before any shared deployment:

```powershell
git mv prisma/migrations/20260822000100_project_scoped_leadership prisma/migrations/20260822000200_project_scoped_leadership
```

- [ ] **Step 5: Regenerate Prisma and the unified OpenAPI contract once**

```powershell
pnpm db:generate
pnpm exec prisma validate --schema prisma/schema.prisma
pnpm export:openapi
git diff --check
```

Expected: one contract snapshot containing both member-enrichment and project-position schemas.

- [ ] **Step 6: Add a migration-order regression test**

Update the migration/schema test to assert both migration directories exist and that fresh migration application produces:

```text
Honor.awardedDatePrecision
OrganizationPosition.projectId
project-lead scope check constraint
project/person uniqueness indexes
```

- [ ] **Step 7: Run the complete backend suite to completion**

```powershell
pnpm test
pnpm db:verify:fresh
pnpm build
git diff --check
```

This command must finish normally. A long-running process with no failed assertion is not a pass.

- [ ] **Step 8: Commit integration-only resolutions**

```powershell
git add prisma src docs test scripts package.json
git diff --cached --check
git commit -m "chore: integrate v02 backend features"
```

---

### Task 5: Create and resolve the unified frontend integration branch

**Files:**
- Create integration branch: `codex/v02-unified-frontend-20260822` from frontend `origin/main`.
- Merge: Task 3 member-enrichment frontend commits plus `ad7af8a` and `1e47911`.
- Regenerate: `packages/api-client/openapi.snapshot.json`, `packages/api-client/src/generated.ts`, and generated client surfaces.

**Interfaces:**
- Consumes: integrated backend OpenAPI snapshot and all frontend feature commits.
- Produces: one frontend tree with public member enrichment and admin organization-position actions.

- [ ] **Step 1: Create a fresh isolated frontend worktree**

At execution time, use `superpowers:using-git-worktrees`. Create `codex/v02-unified-frontend-20260822` from the verified frontend remote main.

- [ ] **Step 2: Cherry-pick member-enrichment frontend commits**

Cherry-pick the exact Task 3 commit hashes in order and confirm the resulting tree builds before adding the position UI.

- [ ] **Step 3: Cherry-pick both position frontend commits**

```powershell
git cherry-pick ad7af8a
git cherry-pick 1e47911df9701b319beea09e6a8c23ea8f42ab2f
```

Resolve the known frontend conflicts:

- `app/assets/css/main.css`: retain member avatar/honor styles and admin dialog action spacing/focus states.
- `packages/api-client/openapi.snapshot.json`: replace with the integrated backend snapshot.
- `packages/api-client/src/generated.ts`: discard conflict edits and regenerate from the integrated snapshot.

- [ ] **Step 4: Regenerate the API Client from the unified backend contract**

Copy the integrated backend `docs/contracts/openapi.snapshot.json` to frontend `packages/api-client/openapi.snapshot.json`, then run:

```powershell
pnpm --filter @hsd/api-client generate
git diff --check
```

Expected generated surfaces include both honor date precision/member fields and project-scoped organization-position endpoints/types.

- [ ] **Step 5: Run focused cross-feature tests**

```powershell
pnpm exec vitest run tests/unit/public-members-api-rendering.test.ts tests/unit/admin-member-position-actions.test.ts tests/unit/organization-api-gateway.test.ts tests/unit/organization-api-stores.test.ts tests/unit/api-client-contract.test.ts
pnpm exec playwright test tests/e2e/member-honors.spec.ts tests/e2e/admin-member-position-actions.spec.ts
```

Expected: public directory behavior and admin position actions both pass in the same tree.

- [ ] **Step 6: Run the complete frontend gates**

```powershell
pnpm test:unit
pnpm typecheck
pnpm build
pnpm test:e2e:real
git diff --check
```

- [ ] **Step 7: Commit integration-only resolutions**

```powershell
git add app packages/api-client tests
git diff --cached --check
git commit -m "chore: integrate v02 frontend features"
```

Verify no temporary environment or UAT log is staged.

---

### Task 6: Run unified code review and create only two pull requests

**Files:**
- Review backend diff: `origin/main...codex/v02-unified-backend-20260822`.
- Review frontend diff: `origin/main...codex/v02-unified-frontend-20260822`.

**Interfaces:**
- Consumes: clean, fully tested integration branches.
- Produces: one backend PR and one frontend PR.

- [ ] **Step 1: Review backend migration and trust boundaries**

Review must explicitly cover:

```text
two migration order
historical PROJECT_LEAD fail-closed behavior
project-scoped uniqueness
automatic core membership on appointment
no automatic admin elevation for project leads
honor proofReference privacy
importer database/backup/snapshot gates
rollback boundaries
```

- [ ] **Step 2: Review frontend permissions and generated contract**

Review must explicitly cover:

```text
OWNER-only mutation affordances
project selection filtering and retry
busy state and duplicate-submit protection
dialog focus management
member directory honor removal
member detail date/title rendering
no private proof/source rendering
generated client matches integrated backend snapshot
```

- [ ] **Step 3: Push only the two integration branches**

```powershell
git push -u origin codex/v02-unified-backend-20260822
git push -u origin codex/v02-unified-frontend-20260822
```

Do not push the four source branches unless explicitly requested for archival purposes.

- [ ] **Step 4: Open and merge PRs in dependency order**

1. Open backend unified PR.
2. Require CI and review green.
3. Merge backend PR and record backend main SHA.
4. Reconfirm/regenerate frontend client if the merged backend contract differs.
5. Require frontend CI and review green.
6. Merge frontend PR and record frontend main SHA.

---

### Task 7: Resolve the production project-lead migration gate before backup

**Files/Data:**
- Read-only query: production `organization_positions` rows where `type='PROJECT_LEAD'`.
- If rows exist, create a reviewed mapping artifact outside Git containing position ID, person, target project ID, and evidence.

**Interfaces:**
- Consumes: merged backend migration and production organization data.
- Produces: either a verified zero-row result or an explicit historical mapping plan.

- [ ] **Step 1: Query production without changing it**

Check every historical `PROJECT_LEAD` row, including revoked rows, because the migration blocks on any row of that type.

- [ ] **Step 2: Follow the zero-row path when no rows exist**

Record query evidence and continue. The fail-closed migration can apply without backfill.

- [ ] **Step 3: Follow the mapping path when rows exist**

Stop the release. For each row, obtain an explicit project assignment from authoritative project membership/business records. Add a reviewed pre-migration data step that sets `project_id` before the scope constraint and indexes are created. Do not guess from center membership or job title.

- [ ] **Step 4: Test the chosen path on a restored production snapshot**

Apply both new migrations to the isolated restore and verify 44 total migrations, project-lead scope constraints, existing organization positions, honors, avatars, and public reads.

---

### Task 8: Perform unified production backup and backend deployment

**Files/Systems:**
- Create: `/var/backups/hsd/<timestamp>-before-v02-unified-release/`.
- Create: immutable backend release from merged backend SHA.
- Preserve: all current and historical releases.

**Interfaces:**
- Consumes: merged backend, migration-gate evidence, and production baseline.
- Produces: verified backup, restore drill, migrated backend, and healthy API/worker.

- [ ] **Step 1: Record production baseline**

Record service states, WorkingDirectory values, 42 migrations, 122 people/accounts before Tang Junjie, 27 core members, six projects, 11 activities, 12 galleries, 359/359 media records, Outbox pending 0, disk space, and loopback-only internal ports.

- [ ] **Step 2: Back up PostgreSQL, MinIO manifest, Nginx, and systemd**

Hash all backup artifacts, apply owner-only permissions, and perform an isolated PostgreSQL restore drill. Do not restore over production.

- [ ] **Step 3: Build the immutable backend release**

```bash
pnpm install --frozen-lockfile
pnpm db:generate
pnpm build
```

- [ ] **Step 4: Apply both migrations**

```bash
pnpm db:status
pnpm db:migrate
pnpm db:status
```

Expected: production moves from 42 to 44 applied migrations.

- [ ] **Step 5: Switch API and worker together**

Point `hsd-api` and `hsd-worker` to the same new backend release, restart both, and require readiness 200, zero restart loops, Outbox pending 0, and representative public reads.

---

### Task 9: Execute production business/data changes behind the unified backend

**Files/Data:**
- Write through OWNER API: Tang Junjie member/account/membership/public projection.
- Apply through guarded importer: accepted member avatars and honors.

**Interfaces:**
- Consumes: healthy unified backend and verified backup.
- Produces: 123 public members, 27 core members, approved avatars/honors, and audited data changes.

- [ ] **Step 1: Create Tang Junjie through `POST /api/v1/admin/members`**

Use a masked OWNER session and exact values:

```json
{
  "name": "汤俊杰",
  "studentId": "202302151672",
  "grade": "2023",
  "className": "2023级软件工程3班",
  "identity": "formal-member",
  "centerId": "UUID resolved from baize-development",
  "duty": "REGULAR",
  "baizeDirection": "BACKEND_ARCHITECTURE"
}
```

Require Person/Account/membership/public projection = 1 and core/position/admin relationships = 0.

- [ ] **Step 2: Run production enrichment plan and dry-run**

```bash
pnpm member-enrichment plan --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
pnpm member-enrichment dry-run --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
```

Require `ok=true`, `writes=0`, accepted manifest counts, and a fresh `snapshotSha256`.

- [ ] **Step 3: Run guarded apply and verify**

Use the verified backup path/hash, fresh snapshot hash, masked OWNER credential, and confirmation `APPLY_MEMBER_ENRICHMENT_20260822`. Then run:

```bash
pnpm member-enrichment verify --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
```

Require `status=VERIFIED`, no duplicate honor stable keys, no missing approved avatar, and no public proof/source leakage.

---

### Task 10: Deploy the unified frontend and verify both feature sets

**Files/Systems:**
- Create: immutable frontend release from merged frontend SHA.
- Modify: `hsd-web` WorkingDirectory only after the build passes.
- Preserve: current frontend release for rollback.

**Interfaces:**
- Consumes: healthy unified backend and verified production data.
- Produces: public member enrichment and OWNER organization-position controls in one web release.

- [ ] **Step 1: Build with the current IP + HTTP production origin**

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
```

Keep the production API origin `http://114.132.236.244` and do not introduce future domain/HTTPS configuration.

- [ ] **Step 2: Switch and verify `hsd-web`**

Restart the web service on the new release. Require port 3000 loopback listening, homepage 200, no restart loop, and unchanged Nginx routing.

- [ ] **Step 3: Verify public member enrichment**

Require:

```text
123 unique public members
27 core members
Tang Junjie searchable once with REGULAR/BACKEND_ARCHITECTURE
directory cards contain no honors
detail honors show date and title without spreadsheet provenance
approved avatars load without 404 or mismatch
no student IDs, contacts, proofReference, object keys, or internal IDs leak publicly
```

- [ ] **Step 4: Verify OWNER organization-position actions**

With a masked OWNER session, test appointment and revocation using disposable or explicitly approved test targets:

```text
set core member only
appoint/revoke center minister
appoint/revoke alliance owner within 1–2 owner bounds
appoint/revoke project lead for a selected active project
project lead remains MEMBER/does not gain ADMIN
appointments automatically preserve/add core membership
revocation does not automatically remove core membership
active organization position blocks demotion to regular
project list loading failure exposes retry and no false success
```

Do not mutate real office holders merely for smoke testing; use approved test data or transactionally reversible fixtures.

- [ ] **Step 5: Run regression and operational checks**

Verify homepage, centers, projects, activities, galleries, login, Dashboard, portal, logout, SSR/hydration, browser navigation, media, service logs, Outbox, and internal port exposure.

---

### Task 11: Close the unified release and update handoff records

**Files:**
- Update: `C:\Users\EDY\Desktop\HSD联盟平台工作交接文档-2026-08-22.md` only after all production checks pass.
- Archive private evidence in the timestamped server backup/report directory.

**Interfaces:**
- Consumes: both merged PRs, releases, migration/data results, and browser evidence.
- Produces: one authoritative v02 baseline.

- [ ] **Step 1: Record final identities**

Record unified backend/frontend PRs and main SHAs, two new migration names, 44 migration total, immutable release paths, previous rollback releases, backup checksums, restore drill, Tang Junjie creation, enrichment counts, and service states.

- [ ] **Step 2: Record validation truthfully**

Separate:

```text
source branch commits
integration tests
CI
merge
backend deployment
database migrations
Tang Junjie creation
member enrichment apply/verify
frontend deployment
public browser verification
OWNER position verification
```

- [ ] **Step 3: Preserve rollback assets**

Keep previous backend/frontend releases, old static release, database dump, MinIO manifest, and configuration backups. Importer rollback affects only imported avatars/honors; it does not delete Tang Junjie or revert organization-position actions.

- [ ] **Step 4: Mark the earlier member-only release plan as superseded**

The unified plan becomes authoritative because the combined release contains two migrations and two feature sets. The older plan's assumption of a 43-migration release must not be used.

---

## Unified Stop Conditions

Stop before push or merge if:

- either remote main changes and integration has not been rebased/retested;
- any source worktree contains unexplained changes;
- the integrated OpenAPI snapshot/client is hand-merged rather than regenerated;
- the backend full test suite does not finish green;
- frontend full tests, typecheck, build, or cross-feature E2E fail;
- any private UAT/import artifact is staged.

Stop before production migration or data write if:

- historical `PROJECT_LEAD` rows exist without an explicit project mapping;
- backup checksum, MinIO manifest, or restore drill fails;
- the database name is not exactly `hsd`;
- migration status is not the expected 42-before/44-after sequence;
- accepted manifest or avatar hashes differ;
- Tang Junjie duplicate checks conflict;
- importer plan/dry-run or snapshot hash fails.

Stop or roll back the affected application layer if public member, OWNER position, service health, media, login, or privacy verification fails. A frontend failure does not justify restoring the database.

## Required Unified Order

```text
freeze four source branches
→ finish and commit member-enrichment backend/frontend locally
→ create fresh unified backend/frontend integration branches
→ integrate schemas and services
→ rename project migration to 20260822000200
→ regenerate unified OpenAPI and API Client
→ complete backend and frontend full test gates
→ push one backend branch and one frontend branch
→ merge backend PR, then frontend PR
→ query/map historical project leads
→ production backup and restore drill
→ deploy backend and migrations 43/44
→ create Tang Junjie
→ apply/verify member enrichment
→ deploy frontend
→ verify public members and organization-position actions
→ update the handoff baseline
```

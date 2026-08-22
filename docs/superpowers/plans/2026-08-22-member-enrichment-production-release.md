# HSD Member Enrichment Production Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Promote the human-approved member-avatar, honor-display, honor-data, and Tang Junjie UAT result into the two repositories, production database, immutable server releases, and public site with verified rollback points.

**Architecture:** Keep the backend and frontend as independent repositories. Merge and deploy the backwards-compatible backend and additive Prisma migration first, create Tang Junjie through the existing OWNER-managed member endpoint, then run the guarded member-enrichment importer against production. Deploy the frontend only after backend and data verification succeed, and preserve the current IP + HTTP topology until the separate domain/ICP/HTTPS project is ready.

**Tech Stack:** NestJS 11, Fastify, Prisma 6, PostgreSQL 16, MinIO/S3, Nuxt 4, Vue 3, Pinia, Vitest, Playwright, Node.js `>=22.19.0 <23`, pnpm 10.33.0, systemd, Nginx.

**Spec:** `C:\Users\EDY\Desktop\HSD联盟平台工作交接文档-2026-08-22.md`, plus the accepted UAT state in Codex task `后端（v01发版接续） (2)` and the user approval recorded on 2026-08-22.

## Global Constraints

- Backend repository: `C:\Users\EDY\.codex\worktrees\member-enrichment-backend`; remote `invader05-language/HSD_alliance_backend`.
- Frontend repository: `C:\Users\EDY\.codex\worktrees\member-enrichment-frontend`; remote `invader05-language/HSD-web-`.
- Never combine backend and frontend changes in one commit or pull request.
- Never stage `.tmp`, `.tmp-uat-real.env`, `.tmp-uat-logs`, Excel files, member photos, certificate images, manifests, database dumps, cookies, passwords, or tokens.
- Treat the frontend `pnpm-workspace.yaml` modification as pre-existing until its ownership is proven; exclude it from feature commits by default.
- Use Node 22.19.0 or 22.20.0. Do not use the bundled Node 24 runtime because both repositories reject it.
- Production remains `NODE_ENV=production` with the explicitly accepted temporary HTTP setting `SESSION_COOKIE_SECURE=false`; do not weaken HttpOnly, SameSite, CSRF, Argon2, login throttling, media scanning, or private object storage.
- Production database writes require a fresh PostgreSQL backup, MinIO manifest, checksums, restore drill, exact database-name check, fresh plan, fresh dry-run, and snapshot hash.
- Do not modify `/var/www/hsd/current`, delete old releases, reset either worktree, force-push, or restore over production.
- UAT acceptance authorizes progression to the formal release workflow; it does not authorize skipping repository review, backup gates, CI, or production verification.

---

### Task 1: Freeze the accepted UAT evidence

**Files:**
- Read: `C:\Users\EDY\.codex\worktrees\member-enrichment-backend\.tmp\member-enrichment\member-enrichment.manifest.json`
- Read: `C:\Users\EDY\.codex\worktrees\member-enrichment-backend\.tmp\member-enrichment\avatars\*`
- Create locally, excluded from Git: `C:\Users\EDY\.codex\worktrees\member-enrichment-backend\.tmp\member-enrichment\uat-acceptance-20260822.json`

**Interfaces:**
- Consumes: UAT API at `http://127.0.0.1:3012` and accepted UI at `http://127.0.0.1:3013`.
- Produces: immutable manifest hash, avatar hash inventory, UAT counts, test results, and an acceptance timestamp used by the production runbook.

- [ ] **Step 1: Reconfirm the two UAT services before freezing evidence**

Run:

```powershell
curl.exe -fsS http://127.0.0.1:3012/api/v1/health/ready
curl.exe -fsS -o NUL -w "%{http_code}" http://127.0.0.1:3013/people/members
```
Expected: API readiness JSON reports the database up; the frontend command prints `200`.

- [ ] **Step 2: Reconfirm the accepted public dataset**

Read `/api/v1/public/members` and `/api/v1/public/core-members` and assert:

```text
public members = 123
unique public IDs = 123
core members = 27
Tang Junjie matches = 1
Tang Junjie duty = REGULAR
Tang Junjie center = 白泽开发中心
Tang Junjie baizeDirection = BACKEND_ARCHITECTURE
Tang Junjie honors = 0
```

- [ ] **Step 3: Freeze the exact source artifacts**

Run from the backend worktree:

```powershell
Get-FileHash -Algorithm SHA256 .tmp\member-enrichment\member-enrichment.manifest.json
Get-ChildItem -LiteralPath .tmp\member-enrichment\avatars -File |
  Get-FileHash -Algorithm SHA256 |
  Sort-Object Path
```

Save the hashes and UAT result in `uat-acceptance-20260822.json`. Do not add the file to Git.

- [ ] **Step 4: Record the verified test baseline**

The acceptance record must distinguish previously verified results from the current rerun:

```text
frontend unit tests: 624/624
backend isolated tests: 474/474
real-stack public scenarios: 7/7
frontend typecheck: passed
frontend production build: passed
backend production build: passed
human UAT: passed
```

---

### Task 2: Close the production-readiness documentation gap

**Files:**
- Create: `docs/runbooks/production-member-profile-enrichment.md`
- Modify: `docs/runbooks/README.md`
- Read: `scripts/member-profile-enrichment.ts`
- Read: `docs/runbooks/backup-restore.md`
- Read: `docs/runbooks/migration-rollback.md`

**Interfaces:**
- Consumes: the existing `pnpm member-enrichment` CLI and OWNER-only managed-member endpoint.
- Produces: one reviewed runbook covering Tang Junjie provisioning, importer gates, verification, and rollback.

- [ ] **Step 1: Document Tang Junjie as a separate audited business operation**

The runbook must require `POST /api/v1/admin/members` through an authenticated OWNER session with this payload after resolving the production Baize center UUID:

```json
{
  "name": "汤俊杰",
  "studentId": "202302151672",
  "grade": "2023",
  "className": "2023级软件工程3班",
  "identity": "formal-member",
  "centerId": "the UUID returned for baize-development",
  "duty": "REGULAR",
  "baizeDirection": "BACKEND_ARCHITECTURE"
}
```

The runbook must prohibit raw SQL and require duplicate checks by both student ID and name before the POST.

- [ ] **Step 2: Document the guarded importer commands**

The runbook must state the exact CLI contract:

```text
pnpm member-enrichment plan
pnpm member-enrichment dry-run
pnpm member-enrichment apply
pnpm member-enrichment verify
pnpm member-enrichment rollback
```

It must document `--manifest`, `--expected-database`, `--snapshot-sha256`, `--backup-path`, and `--backup-sha256`, plus confirmation value `APPLY_MEMBER_ENRICHMENT_20260822` without including any credential.

- [ ] **Step 3: Document rollback boundaries**

State explicitly:

- Importer rollback reverts only batch avatars and honors recorded by `member.enrichment.applied` audit events.
- It does not delete Tang Junjie.
- A failed frontend deployment does not justify a database rollback.
- A failed additive backend deployment should first roll application code back while retaining the compatible migration.
- Restoring production PostgreSQL is an incident decision requiring a new backup and isolated restore validation.

- [ ] **Step 4: Link the runbook from `docs/runbooks/README.md`**

Run:

```powershell
git diff --check
rg -n "production-member-profile-enrichment" docs\runbooks\README.md
```

Expected: no whitespace errors and one runbook index entry.

---

### Task 3: Re-run the release test gates on the exact working trees

**Files:**
- Test: `test/honors.e2e-spec.ts`
- Test: `test/honor-date-precision-spec.ts`
- Test: `test/member-profile-enrichment-spec.ts`
- Test: `tests/unit/public-members-api-rendering.test.ts`
- Test: `tests/e2e/member-honors.spec.ts`
- Test: `tests/e2e/real-stack-smoke.spec.ts`

**Interfaces:**
- Consumes: the accepted UAT implementation and Node 22.19/22.20.
- Produces: fresh release evidence tied to the exact diffs that will be committed.

- [ ] **Step 1: Run backend focused tests**

Run from the backend worktree with Node 22.19 or 22.20 first on `PATH`:

```powershell
pnpm test -- test/honors.e2e-spec.ts test/honor-date-precision-spec.ts test/member-profile-enrichment-spec.ts test/members.e2e-spec.ts
```

Expected: all selected tests pass against an isolated test database.

- [ ] **Step 2: Run the full backend gates**

```powershell
pnpm test
pnpm db:generate
pnpm exec prisma validate --schema prisma/schema.prisma
pnpm build
git diff --check
```

Expected: full tests, Prisma validation, build, and whitespace check pass.

- [ ] **Step 3: Run the frontend gates**

Run from the frontend worktree with Node 22.19 or 22.20 first on `PATH`:

```powershell
pnpm test:unit
pnpm typecheck
pnpm build
pnpm test:e2e:real
git diff --check
```

Expected: unit, type, build, real-stack, and whitespace gates pass. Authentication tests must use a real secure credential flow or remain explicitly unclaimed; placeholder credentials may not count as a pass.

- [ ] **Step 4: Review the final diffs for privacy and scope**

```powershell
git status --short
git diff --name-only
git diff --check
```

Reject the release if any diff or untracked commit candidate contains Excel files, images, `.env`, dumps, manifests, local absolute source paths, `proofReference` in a public DTO, or secrets.

---

### Task 4: Commit and review the backend repository independently

**Files:**
- Modify/Create: reviewed backend product, migration, importer, contract, tests, runbook, and this plan.
- Exclude: `.tmp/**`, Excel files, images, database dumps, logs, and credentials.

**Interfaces:**
- Consumes: Task 3 backend green gates.
- Produces: a backend pull request based on `f2bd895493e50bc3b549669c367cffad926e1d55`.

- [ ] **Step 1: Confirm remote main still matches the reviewed base**

```powershell
git ls-remote origin refs/heads/main
git rev-parse HEAD
git status --short
```

If remote main changed, fetch, integrate without force, and rerun Task 3.

- [ ] **Step 2: Stage only reviewed backend paths**

Use exact path staging; do not use `git add .`:

```powershell
git add package.json prisma/schema.prisma prisma/migrations/20260822000100_honor_date_precision
git add src/common/openapi/phase-one-response.dto.ts src/honors src/members/members.service.ts src/members/public-member.mapper.ts src/prisma/member-profile-enrichment.ts
git add scripts/member-profile-enrichment.ts docs/contracts docs/runbooks test
git add docs/superpowers/plans/2026-08-22-member-enrichment-production-release.md
git status --short
```

- [ ] **Step 3: Commit, push, and open the backend pull request**

```powershell
git commit -m "feat: enrich public member profiles"
git push -u origin codex/member-enrichment-backend-20260822
```

The pull request must include migration classification (additive), importer gates, test counts, UAT evidence, privacy checks, backup requirements, and rollback boundaries.

- [ ] **Step 4: Require review and CI before merge**

Merge only when review finds no unresolved Critical or Important issue and all available CI checks are green. Record the final backend `main` SHA.

---

### Task 5: Commit and review the frontend repository independently

**Files:**
- Modify: reviewed frontend application, generated API client, tests, and styles.
- Exclude: `.tmp-uat-real.env`, `.tmp-uat-logs/**`, and `pnpm-workspace.yaml` unless a diff review proves it is required by this feature.

**Interfaces:**
- Consumes: Task 3 frontend green gates and the backend OpenAPI contract.
- Produces: a frontend pull request based on `71cc132d019aed0c6d62c234c7cb61863ee3468b`.

- [ ] **Step 1: Confirm remote main and regenerate the API client if the backend contract changed**

Compare `docs/contracts/openapi.snapshot.json` with `packages/api-client/openapi.snapshot.json`, regenerate using the repository's existing generator, and rerun the frontend tests if the generated output changes.

- [ ] **Step 2: Stage only reviewed frontend paths**

```powershell
git add app packages/api-client tests
git status --short
```

Before committing, confirm `.tmp-uat-real.env`, `.tmp-uat-logs/`, and `pnpm-workspace.yaml` are not staged.

- [ ] **Step 3: Commit, push, and open the frontend pull request**

```powershell
git commit -m "feat: publish enriched member profiles"
git push -u origin codex/member-enrichment-frontend-20260822
```

The pull request must state that directory cards no longer show honors, member details show normalized award dates and titles without spreadsheet provenance, and Tang Junjie renders through the real public API.

- [ ] **Step 4: Require review and CI before merge**

Merge only after CI passes and the backend contract is already merged or proven compatible. Record the final frontend `main` SHA.

---

### Task 6: Create the production backup and immutable backend release

**Files/Systems:**
- Create on server: `/var/backups/hsd/<timestamp>-before-member-enrichment/`
- Create on server: `/var/www/hsd/releases/<timestamp>-<backend-sha>-<frontend-sha>/backend`
- Preserve: current API/worker/web releases and `/var/www/hsd/releases/20260803-161247-7b26842c`

**Interfaces:**
- Consumes: merged backend SHA and existing production environment file `/var/lib/hsd/hsd.env`.
- Produces: verified PostgreSQL dump, MinIO manifest, configuration snapshots, and an immutable backend release.

- [ ] **Step 1: Run a read-only production preflight**

Record:

```text
hsd-api, hsd-worker, hsd-web, nginx active state
systemd WorkingDirectory values
current migration count and status
122 people/accounts before Tang Junjie
27 core members
6 projects, 11 activities, 12 galleries
359 MediaAsset and 359 MediaAttachment baseline
Outbox pending = 0
loopback-only internal ports
disk space sufficient for release, dump, and media growth
```

- [ ] **Step 2: Create and hash the production backups**

Create a PostgreSQL dump, record its SHA-256, create a MinIO key/size/ETag manifest, and copy Nginx/systemd configuration into the timestamped backup directory. Set owner-only permissions.

- [ ] **Step 3: Perform an isolated restore drill**

Restore the dump into a new isolated database, verify Prisma migration status and representative counts, start no production worker against it, and record the restore result and elapsed time.

- [ ] **Step 4: Build the immutable backend release**

Use the merged backend SHA, Node 22.19/22.20, and pnpm 10.33.0:

```bash
pnpm install --frozen-lockfile
pnpm db:generate
pnpm build
```

Copy the verified production dump into the new backend release under `.tmp/production-backups/` so the importer backup gate can verify it. Securely stage the accepted manifest and avatar files under `.tmp/member-enrichment/`; do not add them to Git or the public web root.

---

### Task 7: Deploy the backend, migrate, and provision Tang Junjie

**Files/Systems:**
- Modify on server: `hsd-api` and `hsd-worker` WorkingDirectory values.
- Apply: migration `20260822000100_honor_date_precision`.
- Write through API: Tang Junjie member/account/membership/public projection/audit record.

**Interfaces:**
- Consumes: Task 6 release and backup evidence.
- Produces: healthy compatible backend with migration 43 and production member count 123.

- [ ] **Step 1: Apply the additive migration before switching code**

```bash
pnpm db:status
pnpm db:migrate
pnpm db:status
```

Expected: all 43 migrations applied. If migration deployment fails, stop before code or data writes and follow `docs/runbooks/migration-rollback.md`.

- [ ] **Step 2: Switch API and worker together**

Point both services at the same new backend release, run `systemctl daemon-reload`, restart API and worker, and require:

```text
hsd-api active, NRestarts = 0
hsd-worker active, NRestarts = 0
GET /api/v1/health/ready = 200
Outbox pending = 0
```

- [ ] **Step 3: Duplicate-check and create Tang Junjie through the OWNER endpoint**

Use a masked interactive OWNER credential. Confirm no production `Person` or `Account` exists for student ID `202302151672` and no Person exists with name `汤俊杰`, resolve the `baize-development` center UUID, then POST the exact payload from Task 2.

Expected:

```text
HTTP 201
Person = 1
Account = 1
active CenterMembership = 1
PublicMemberProjection = 1
CoreMemberRelation = 0
center leadership/organization positions = 0
adminLevel = MEMBER
mustChangePassword = true
```

- [ ] **Step 4: Recheck public reads before the enrichment import**

Require 123 unique public members, Tang Junjie visible once, 27 core members, and no regression in projects, activities, galleries, or media reads.

---

### Task 8: Run the guarded production enrichment import

**Files:**
- Read on server: `.tmp/member-enrichment/member-enrichment.manifest.json`
- Read on server: `.tmp/member-enrichment/avatars/*`
- Read on server: `.tmp/production-backups/<backup-file>`
- Create outside Git: machine-readable `plan`, `dry-run`, `apply`, and `verify` result files.

**Interfaces:**
- Consumes: migrated production backend, Tang Junjie production record, accepted manifest hash, backup hash, and masked OWNER credentials.
- Produces: 60 approved public honors and 60 approved member avatars without public source provenance.

- [ ] **Step 1: Load production configuration without printing it**

Run from the new backend release in a protected shell:

```bash
set -a
. /var/lib/hsd/hsd.env
set +a
export HSD_IMPORT_API_BASE='http://127.0.0.1:3001'
export HSD_IMPORT_ORIGIN='http://114.132.236.244'
export HSD_IMPORT_ACCOUNT='202402210204'
read -rsp 'OWNER password: ' HSD_IMPORT_PASSWORD
export HSD_IMPORT_PASSWORD
```

Do not echo the environment or store the password in a file.

- [ ] **Step 2: Run plan and dry-run against the exact production database**

```bash
pnpm member-enrichment plan --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
pnpm member-enrichment dry-run --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
```

Require `ok=true`, `writes=0`, no missing or mismatched member, and counts matching the accepted manifest. Capture the fresh `snapshotSha256` from the plan result.

- [ ] **Step 3: Execute the guarded apply**

Set the exact confirmation value in the protected shell:

```bash
export HSD_MEMBER_ENRICHMENT_CONFIRM='APPLY_MEMBER_ENRICHMENT_20260822'
pnpm member-enrichment apply \
  --manifest .tmp/member-enrichment/member-enrichment.manifest.json \
  --expected-database hsd \
  --snapshot-sha256 "$SNAPSHOT_SHA256" \
  --backup-path "$BACKUP_RELATIVE_PATH" \
  --backup-sha256 "$BACKUP_SHA256"
```

`SNAPSHOT_SHA256`, `BACKUP_RELATIVE_PATH`, and `BACKUP_SHA256` must be assigned directly from the immediately preceding plan and verified backup results in the same protected shell. Any mismatch must fail closed.

- [ ] **Step 4: Verify the applied batch and idempotency**

```bash
pnpm member-enrichment verify --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
pnpm member-enrichment plan --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
```

Require `status=VERIFIED`, no errors, no duplicate honors, no missing avatars, and a second application plan showing no unintended duplicate writes.

- [ ] **Step 5: Clear process-only credentials**

```bash
unset HSD_IMPORT_PASSWORD HSD_MEMBER_ENRICHMENT_CONFIRM
```

Keep the manifest, images, and result files private; do not move them into the frontend release or Nginx document root.

---

### Task 9: Deploy the merged frontend and run public production verification

**Files/Systems:**
- Create on server: immutable frontend release from the merged frontend SHA.
- Modify on server: `hsd-web` WorkingDirectory only after the build passes.
- Preserve: current frontend release as immediate rollback target.

**Interfaces:**
- Consumes: verified backend production data and merged frontend SHA.
- Produces: public member directories and detail pages using the approved layout and real data.

- [ ] **Step 1: Build the frontend with the current HTTP production origin**

Use Node 22.19/22.20 and pnpm 10.33.0. Keep the current same-origin API base `http://114.132.236.244`; do not introduce the future domain or HTTPS configuration in this release.

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
```

- [ ] **Step 2: Switch only the web service**

Point `hsd-web` to the new immutable frontend release, restart it, and require port 3000 loopback listening, `hsd-web` active with zero restarts, and the public homepage returning 200. Nginx routing should remain unchanged.

- [ ] **Step 3: Run public browser regression**

Verify on `http://114.132.236.244`:

```text
/people/members returns 123 unique members
/people/core returns 27 core members
Tang Junjie is searchable and opens without 404
Tang Junjie shows default avatar and no empty honor module
directory cards show no honor rows
honored member detail pages show dates and award titles only
no spreadsheet filenames, row numbers, proofReference, student IDs, contact data, object keys, or internal UUIDs leak publicly
60 imported avatars load without 404, stretching, or member mismatch
refresh, direct deep link, browser back/forward, SSR, and hydration work
projects, activities, galleries, centers, homepage, login, Dashboard, portal, and logout still work
```

- [ ] **Step 4: Run operational checks**

Require no new sustained API/Nginx 5xx, no process restart loop, Outbox pending 0, internal ports still loopback-only, and expected MediaAsset/MinIO growth consistent with the import report.

---

### Task 10: Close the release and update the handoff baseline

**Files:**
- Update outside Git unless explicitly requested otherwise: `C:\Users\EDY\Desktop\HSD联盟平台工作交接文档-2026-08-22.md`
- Create private release evidence under the timestamped server backup/report directory.

**Interfaces:**
- Consumes: merged SHAs, backup checksums, migration result, import results, service status, and browser evidence.
- Produces: one authoritative post-release baseline for the next development task.

- [ ] **Step 1: Record the final release facts**

Record:

```text
backend main SHA and PR
frontend main SHA and PR
backend and frontend immutable release directories
previous rollback release directories
backup directory and checksum result
migration count = 43
production public members = 123
production core members = 27
Tang Junjie account/membership/public projection result
imported avatar and honor counts
test, build, CI, UAT, production verify, and public browser results
service states, restarts, Outbox, ports, and HTTP trial risk
```

- [ ] **Step 2: Preserve rollback points**

Do not delete the previous API, worker, web, static, database, or MinIO rollback assets. Document application rollback separately from importer rollback and database restore.

- [ ] **Step 3: Update the handoff document**

Change the old production baseline only after all production gates pass. Clearly distinguish the completed member-enrichment release from the still-pending domain, ICP, and HTTPS project.

- [ ] **Step 4: Stop with a truthful completion report**

If any production gate fails, report the exact failing gate and current rollback state. Claim full completion only when code merge, production data, deployment, public verification, and updated handoff evidence are all complete.

---

## Release Stop Conditions

Stop before production data writes if any of these occurs:

- remote main changes after the final reviewed test run;
- backend or frontend CI fails;
- migration is no longer additive or `pnpm db:status` is unexpected;
- PostgreSQL backup hash or restore drill fails;
- MinIO manifest cannot be generated or verified;
- current database is not exactly `hsd`;
- accepted manifest or avatar hashes differ from the UAT evidence;
- production contains a conflicting Tang Junjie student ID, name, account, center, or membership;
- plan/dry-run reports missing, mismatched, duplicate, or unexpected members;
- snapshot hash changes before apply;
- any credential, local path, proof reference, or object key appears in a public response;
- API, worker, web, Nginx, media, or public regression fails without a verified rollback path.

## Execution Order

The required order is:

```text
freeze UAT evidence
→ complete runbook and release tests
→ backend PR/CI/merge
→ frontend PR/CI/merge
→ production backup and restore drill
→ backend migration and deployment
→ create Tang Junjie through OWNER API
→ production plan/dry-run/apply/verify
→ frontend deployment
→ public and authenticated regression
→ update handoff baseline
```

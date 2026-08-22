# Production member-profile enrichment

This runbook is the change-control procedure for the accepted member avatar and honor import.
It is deliberately separate from the Tang Junjie member/account provisioning step.

## Safety gates

- Run every command against the expected PostgreSQL database `hsd`. Refuse to continue when the
  resolved database name differs.
- Complete the production PostgreSQL backup, MinIO object manifest, SHA-256 checks, and isolated
  restore drill before any production write. Record the backup directory and hashes in the private
  release report; do not commit them.
- Take a fresh read-only application snapshot immediately before `plan` and record its
  `snapshotSha256`. A plan or dry-run from an older snapshot is invalid.
- Use a masked OWNER session for the admin member creation and guarded importer operations. Never
  put a password, cookie, token, credential, or private manifest in Git, chat, or logs.
- `plan` and `dry-run` must report `ok=true` and `writes=0`. Any duplicate, hash mismatch, database
  mismatch, missing source, or snapshot conflict is a stop condition.
- The apply confirmation must be exactly `APPLY_MEMBER_ENRICHMENT_20260822` and must include the
  verified backup path/hash and the fresh snapshot hash.

## Tang Junjie provisioning

Before creating the member, query by both student ID `202302151672` and normalized name `汤俊杰`.
If either query returns an existing Person, account, membership, or public projection, stop and
resolve the duplicate through the OWNER workflow; do not create a second record.

Create only through `POST /api/v1/admin/members` with a masked OWNER session and the approved values:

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

After creation, verify exactly one Person, Account, membership, and public projection. Verify zero
core-membership, organization-position, ADMIN, and OWNER relationships. The initial avatar is the
default avatar and there are no honors.

## Plan and dry-run

Use the accepted manifest from the protected import workspace. The manifest itself is private and
must stay outside Git.

```bash
pnpm member-enrichment plan --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
pnpm member-enrichment dry-run --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
```

The recorded results must include `ok=true`, `writes=0`, accepted manifest counts, and a fresh
`snapshotSha256`. Compare every approved avatar and honor hash with the manifest before apply.

## Guarded apply and verification

Run apply only after the backup, snapshot, and dry-run gates are independently recorded. Keep the
import batch ID and output outside Git.

```bash
pnpm member-enrichment apply --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd --backup-path <verified-backup-path> --backup-sha256 <verified-backup-sha256> --snapshot-sha256 <fresh-snapshot-sha256> --confirm APPLY_MEMBER_ENRICHMENT_20260822
pnpm member-enrichment verify --manifest .tmp/member-enrichment/member-enrichment.manifest.json --expected-database hsd
```

Verification must report `status=VERIFIED`, no duplicate honor stable keys, no missing approved
avatar, and no public proof/source leakage. Public responses must not expose student IDs, contact
fields, `proofReference`, object keys, source paths, or internal IDs.

## Rollback boundary

Importer rollback is batch-scoped: it may remove or restore only the avatar/honor records and
objects created by the recorded enrichment batch. It must not delete Tang Junjie, undo account or
membership provisioning, revert organization positions, or restore the database over production.
For a failed application release, roll back the affected API/worker/web release first and preserve
the database and private evidence for review.

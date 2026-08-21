# Core member roster synchronization runbook

This runbook applies the confirmed 18-person core-member roster. It changes only
the current center membership duty, the core-member relation, and the public
profile visibility flag. It does not change account level, account status,
password state, center, or organization positions.

## Safety gates

- Run the same plan against `hsd_test`, `hsd_integration`, and finally `hsd`.
- A write requires the exact `current_database()` gate and a fresh snapshot hash.
- `apply` and `rollback` require
  `HSD_CORE_MEMBER_ROSTER_CONFIRM=APPLY_CORE_MEMBER_ROSTER_20260816`.
- A production write additionally requires a verified dump under
  `.tmp/production-backups` and its SHA-256.
- Never place passwords, tokens, sessions, or connection strings in arguments or
  reports.

## Commands

```powershell
# Read-only plan; capture the printed snapshotSha256.
pnpm core-member-roster plan --expected-database hsd

# Dry-run must report the same fresh preflight without writing.
pnpm core-member-roster dry-run --expected-database hsd

# Apply after the test and integration runs, using the fresh hash and verified dump.
$env:HSD_CORE_MEMBER_ROSTER_CONFIRM='APPLY_CORE_MEMBER_ROSTER_20260816'
pnpm core-member-roster apply `
  --expected-database hsd `
  --snapshot-sha256 <fresh-plan-hash> `
  --backup-path .tmp/production-backups/hsd-before-core-member-roster-<timestamp>.dump `
  --backup-sha256 <dump-sha256>

pnpm core-member-roster verify --expected-database hsd
```

`rollback` is intentionally journal-driven. It restores only fields whose
versions and identities still match the batch's post-apply journal; any manual
change causes a fail-closed `ROLLBACK_STATE_CHANGED` result.

## Acceptance checks

- 18 fixed student IDs are active formal members in their confirmed centers.
- All 18 have `center_memberships.duty=CORE` and one active
  `core_member_relations` row.
- All 18 have a public member projection and `publicProfileEnabled=true`.
- All 18 remain `ENABLED/MEMBER`, with their existing `mustChangePassword`
  values and organization positions unchanged.
- The public core-member endpoint and the owner/center-scoped management list
  return the expected entries without private fields.

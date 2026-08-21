# Backup and restore drill

## Backup

Use a managed PostgreSQL backup/PITR policy or an encrypted `pg_dump` performed by an account with
the minimum backup permissions. Back up the private object-storage bucket with versioning or an
equivalent immutable-copy policy; a database backup alone cannot restore media. Store database and
bucket backups separately from production credentials and regularly test their readability.

Before changing migrations or performing manual recovery, capture a fresh database backup and
record the release SHA and migration status:

```powershell
pnpm db:status
```

## Restore drill

1. Create an isolated restore database and an isolated bucket. Never restore over production.
2. Restore PostgreSQL using the managed platform procedure or `pg_restore` matching the backup
   format; restore the bucket snapshot with its provider procedure.
3. Set `DATABASE_URL` to the isolated target and run `pnpm db:status`.
4. Start the API and verify `/api/v1/health/ready`, representative public reads, a known member
   login, and a media read authorized by the API.
5. Inspect outbox rows before starting a worker. Restoring a point in time can legitimately include
   unprocessed events; use [the worker runbook](outbox-worker.md), not ad-hoc updates.
6. Record actual recovery time and data-loss window. This repository defines neither an RPO nor an
   RTO; operations must set and test them before production launch.

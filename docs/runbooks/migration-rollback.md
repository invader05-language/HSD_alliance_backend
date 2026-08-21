# Migration rollback decision tree

Prisma migrations in this service are deploy-only. There is no generated down-migration command.
Never delete or edit a migration that has reached a shared environment.

1. **Before migration:** take a verified backup, run `pnpm db:generate`, then validate the schema:
   `pnpm exec prisma validate --schema prisma/schema.prisma`.
2. **Compatible expansion only?** Additive columns/tables/indexes may be deployed before code. Use
   `pnpm db:migrate` (which invokes `prisma migrate deploy`), check `pnpm db:status`, then deploy
   compatible code.
3. **Destructive or data-rewriting change?** Stop. Require an approved expand/backfill/contract
   sequence, a tested restore, and a maintenance decision. Do not apply it as a routine rollout.
4. **Failure before code deploy:** stop the release, inspect `pnpm db:status`, and repair forward
   with a new reviewed migration if data is intact. Restore only with the backup/restore drill.
5. **Failure after code deploy:** first roll back application code only if the schema remains
   backwards compatible. Otherwise keep the application stopped, restore to an isolated target,
   validate the recovery, and make an explicit incident decision before production restoration.

Run the same migration path against the isolated `hsd_test` database before release. Do not point
`TEST_DATABASE_URL` at development or production.

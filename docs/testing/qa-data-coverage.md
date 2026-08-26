# QA data coverage

The QA seed is an additive, deterministic fixture graph for full-system page and API checks. It is separate from `db:seed`; run it with `pnpm run db:seed:qa` only after setting the exact opt-in `ALLOW_TEST_SEED=true` and targeting the PostgreSQL database named exactly `hsd_test`.

## Safety boundary

- The command refuses any opt-in other than the exact string `ALLOW_TEST_SEED=true`, any database other than `hsd_test`, any missing, extra, unfinished, rolled-back, or checksum-drifted local Prisma migration, or a missing required application table/constraint before starting a write transaction.
- All writes happen in one transaction. A conflicting immutable relationship on an existing QA-owned record aborts and rolls back the complete run.
- The seed never uses `deleteMany`, reset, DROP, truncate, or an empty-database assumption. It incrementally upserts only stable QA slugs, usernames, business markers, composite keys under QA parents, or deterministic UUIDs owned by this fixture.
- Existing non-QA records are neither deleted nor enumerated for modification. A non-QA recruitment window overlap or a portal singleton without complete QA ownership proof aborts the transaction.
- Every person and content value is synthetic. Accounts use stable QA usernames, but their initial password material is randomly generated, hashed, and never printed; use the normal administrative reset flow if interactive login is required. Sessions, cookies, CSRF values, and public token literals are not seeded.

## Stable QA markers

The principal markers are `qa-owner`, `qa-admin`, `qa-center-admin`, `qa-member`, the four `qa-*-development`/center slugs, `qa-open-recruitment`, `qa-home-flash`, `qa-home-news`, `qa-public-project`, `qa-public-activity`, `qa-public-gallery`, `qa-public-resource`, `qa-member-resource`, and `qa-getting-started`. Database-generated public tokens remain opaque: tests discover them from routed records and must never assume a fixed literal. Portal documents/publications are schema-constrained singletons named `global`; the seed locks the document and proves every historical revision creator and source, both current revision creators, and the publisher are QA-owned. An already exact graph is reused without a revision, reference, or version change. A changed but proven QA-owned graph is replaced through compare-and-swap.

## Module manifest

`src/prisma/qa-coverage.ts` is the authoritative manifest. Its TypeScript-AST validator derives only local bindings actually used by the `AppModule` imports array; a new business or support module without an explicit manifest entry fails validation. Every entry includes a unique stable fixture or behavior probe ID, and `executeQaCoverageProbes()` executes each ID against real database evidence and reports drift rather than treating the ID as documentation only.

Fixture-backed modules cover authentication identities, members, admin scope, organization positions, homepage derivations, recruitment and assessments, four centers, imports, content, portal slots/publication, dashboard source data, outbox receipts, media, uploads, projects, activities, registrations, galleries, resources, honors, growth, and help. Honor soft-delete fields and existing rows remain database-level data and are not exposed as a product surface.

`PrismaModule` and `HealthModule` are intentionally behavior-backed. Prisma coverage is the database/migration guard, transaction rollback boundary, idempotency test, and normal database verification. Health coverage remains in the application health tests; creating a meaningless health row would not exercise health behavior. Storage is also a behavior boundary: QA rows provide ready image/video metadata, public and member-restricted attachment relationships, safe object keys, and routeable media identifiers, while the seed does not upload binary objects.

## Storage deployment boundary

The metadata deliberately points at synthetic `qa-seed/` object keys without creating objects. Server deployment validation must separately confirm bucket credentials, object existence for any deployment-provided QA binaries, safe variants, thumbnails, and signed/public route behavior. Neither the seed nor its logs contain bucket credentials, access keys, tokens, or real personal information.

## Verification

Run `pnpm run test:qa-seed` for the disposable-PostgreSQL integration test. It preserves pre-existing non-QA sentinels, compares two complete QA graph snapshots, executes all manifest probes, exercises real public services plus the admin account controller/service, and verifies immutable-conflict and full portal-history rollback plus changed-state CAS. The normal `pnpm test`, `pnpm run db:verify:fresh`, and `pnpm run build` gates remain required.

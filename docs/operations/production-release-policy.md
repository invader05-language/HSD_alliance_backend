# HSD Production Release Policy

## Release identity

Every API, worker, and web process must run from one immutable directory under
`/var/www/hsd/releases/<release-id>`. The release directory contains
`release-manifest.json` with the backend/frontend commits, tree IDs, source
cleanliness, parent release, and deterministic artifact hashes. If the legacy
`release.json` compatibility file is present, its release identity, source,
cleanliness, and artifact fields must match the canonical manifest.

Before deployment, verify all of the following:

- candidate source is clean and both commits are present on the remote;
- the previous production manifest exists and has `hotfixPending: false`;
- API and worker commits are the intended pair;
- artifact hashes match both release metadata files;
- database backup and restore-list validation completed.

For a Linux production build, pass clean, committed source checkouts as
`--backend-root` and `--frontend-root`, and pass the Linux build output paths as
`--artifact-backend-root` and `--artifact-frontend-root` to
`release-provenance.cjs manifest`. This keeps source identity checks tied to
Git while hashing the exact platform-native artifacts that will be deployed.
Do not generate the candidate manifest from ignored Windows `dist` or `.output`
directories.

Any failed check blocks deployment. Do not repair a release by copying one
compiled file from another release.

## One-time legacy provenance bridge

The production directory `20261008T164741Z-8deb5f7-b93782d` is known to have
stale `release-manifest.json` and process `RELEASE_ID` metadata. Only for the
single transition away from that exact parent, deployment may attach a
read-only provenance receipt to that deployment's `/var/backups/hsd/` record.
The receipt must record the legacy release ID, hashes of both original metadata
files and the effective service configuration, independently recomputed API
and web artifact hashes, source commits and tree IDs, the mismatch explanation,
UTC verification time, and the commands/checks used.

The bridge is valid only after all three running directories are confirmed to
be the same release, the artifact hashes in `release.json` have been recomputed
successfully, the listed source commits and trees resolve in clean local and
remote repositories, and the executable source/build differences have been
reviewed with no unexplained hotfix or artifact drift. Preserve the original
release files and directory unchanged. A receipt is evidence about this known
parent only; the new candidate must pass every normal source, manifest,
artifact, test, backup, and HTTPS check. Do not rewrite the old manifest or
generalize this exception to other releases or drift types. If any executable
difference cannot be explained, stop the production switch and retain the
current release while continuing source-level investigation.

## Data protection

Deployments do not run migrations unless a separately approved migration plan
exists. Take a `pg_dump -Fc` backup before switching services, verify it with
`pg_restore --list`, and compare aggregate counts before and after the switch.
Never clear login limits or modify member, registration, account, password, or
administrator data as part of a release.

## Service configuration

Only the release-managed canonical drop-in may define `WorkingDirectory` and
`ExecStart` for `hsd-api`, `hsd-web`, and `hsd-worker`. Historical drop-ins are
moved to the release backup directory, not deleted. API and worker must use
the same backend release. Run `systemd-analyze verify` and health probes after
each restart. API and worker load their secret production files before the
release-specific nonsecret runtime overrides; the web service receives no API
secret environment files and must use the reviewed HTTPS API origin.

## Rollback

Rollback means restoring the previous canonical drop-in and restarting the
affected service. Do not restore the database for an application-only rollback.
Rollback immediately on failed readiness, homepage SSR errors, data invariant
violations, or a service starting from an unexpected release.

# Operations runbooks

These runbooks describe the implemented HSD API behavior and explicitly identify controls that are
not yet automated. They apply to the API (`/api/v1`), its PostgreSQL database, the private
S3-compatible storage bridge, ClamAV, and the transactional-outbox worker.

- [Deployment](deployment.md)
- [Backup and restore drill](backup-restore.md)
- [Migration rollback decision tree](migration-rollback.md)
- [Outbox worker](outbox-worker.md)
- [Monitoring and incident response](monitoring.md)
- [Audit retention and media lifecycle](data-lifecycle.md)
- [Production member-profile enrichment](production-member-profile-enrichment.md)

The root `compose.yaml` is local infrastructure only. It deliberately does not deploy the API or
worker; run both under a production supervisor with independent health and restart policies.

# Audit retention and media lifecycle

`AuditEvent` rows are written by application transactions and provide accountability for privileged
actions. This repository has no audit-retention scheduler, archival policy, legal-hold mechanism,
or deletion command. Before setting a retention period, obtain legal/privacy approval, define the
authoritative archive, test retrieval, and use a reviewed migration/maintenance job. Do not run
ad-hoc deletes against `audit_events`.

Uploads and media assets retain private object keys and can be referenced by published content,
portal, project, and activity revisions. There is no public-media garbage collector or supported
object-deletion command. Do not delete objects based solely on an apparent lack of current
attachments: historical publication references and rolling deployments can still require them.

Any future GC must first produce a dry-run inventory, prove it considers all publication-reference
tables and active uploads, retain a recoverable object-storage version window, and emit an audit
record for each deletion. Until then, capacity planning and bucket lifecycle rules must preserve
objects rather than infer they are safe to remove.

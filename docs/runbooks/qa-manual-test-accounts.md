# QA manual-test accounts

This runbook prepares synthetic accounts in `hsd_test` for the team’s manual
pre-release checks. It is not a general password-reset tool and must never be
run against a production database.

## Account set

The command accepts only the following fixed usernames:

- `qa-owner` — alliance owner
- `qa-center-admin` — Baize Development Center minister
- `202699990011` — New Media Center minister
- `202699990012` — Tuowei Planning Center minister
- `202699990013` — Talent Development Center minister
- `202699990010` — Baize Development Center minister (additional synthetic account)
- `qa-core-member` — formal member with the core-member title
- `qa-member` — formal regular member
- `202699990001` — preparatory member

The following additional preparatory-member accounts are provisioned by the
closeout utility for parallel recruitment and assessment scenarios:

- `202699990021`
- `202699990022`
- `202699990023`
- `202699990024`
- `202699990025`

Center ministers use the existing scoped administrator permission projection;
the title is represented by the active organization position. Core member is a
title/relationship on a normal `MEMBER` account, not a separate login role.

## Safety gates

The utility refuses `NODE_ENV=production`, requires
`HSD_TEST_ACCOUNT_ACCESS_CONFIRM=hsd_test`, verifies
`SELECT current_database()` is exactly `hsd_test`, validates the fixed account
allowlist and expected permission projection, and uses `AuthService` for the
password change. It revokes all sessions after each change. Passwords are read
only from `QA_MANUAL_ACCOUNT_PASSWORD` and are never printed or persisted.

Use a hidden prompt in the server terminal; do not place a password in shell
history, a unit file, a command-line argument, Git, or a log:

```bash
read -r -s QA_MANUAL_ACCOUNT_PASSWORD
export QA_MANUAL_ACCOUNT_PASSWORD
export NODE_ENV=qa
export HSD_TEST_ACCOUNT_ACCESS_CONFIRM=hsd_test
export QA_MANUAL_ACCOUNT_USERNAMES=qa-owner,qa-center-admin,qa-core-member,qa-member,202699990001
pnpm qa:manual-account-access
unset QA_MANUAL_ACCOUNT_PASSWORD QA_MANUAL_ACCOUNT_USERNAMES HSD_TEST_ACCOUNT_ACCESS_CONFIRM
```

Run the command for the three newly provisioned minister accounts only after
their official member-creation and center-appointment API calls have
completed, or omit `QA_MANUAL_ACCOUNT_USERNAMES` once all nine accounts exist.

The additional Baize minister account is created only by the protected
`qa:white-ze-minister-account` utility. It uses username `202699990010`,
student ID `999900000010`, a formal-member/core-membership projection, and an
active `CENTER_MINISTER` position scoped to `baize-development`. It is
idempotent after the exact graph exists and refuses any partial or conflicting
identity. The password is supplied only through
`QA_WHITE_ZE_MINISTER_PASSWORD` during an approved `hsd_test` apply.

The five additional preparatory accounts are created with the dedicated
`qa:preparatory-accounts` utility. It refuses production mode, verifies that
the active connection is `hsd_test`, never overwrites an existing account, and
accepts the password only through `QA_PREPARATORY_PASSWORD`:

```bash
export NODE_ENV=qa
read -r -s QA_PREPARATORY_PASSWORD
export QA_PREPARATORY_PASSWORD
pnpm qa:preparatory-accounts
unset QA_PREPARATORY_PASSWORD NODE_ENV
```

## Verification

After the command reports the sanitized username list, verify through the
normal login flow that each account can sign in and that the session response
has `mustChangePassword=false`. Verify the account projection and active
center-minister/core-member/preparatory relationships through the normal API;
do not inspect or copy password hashes.

# Legacy 2FA data is carried forward insert-only, and the old columns go one minor later

Before 6.3, 2FA lived in two stores: `User.twoFactorSecret` / `User.backupCodes`, written by the settings actions, and Better Auth's `TwoFactor`, which sign-in reads. A copy that rebuilds a `TwoFactor` row from the old columns would bring back backup codes the user already spent at sign-in, because nothing ever removed them from the old array. So the 6.3 data migration only inserts (`ON CONFLICT ("userId") DO NOTHING`) for accounts with 2FA on, an old secret and no row, skips and reports any row it can't read without aborting, and writes the latin1 format every existing row already uses. A small insert-only fallback in the verify hooks heals rows the migration skipped. 6.4 runs the copy once more, drops the old columns, and keeps 2FA on for any account it still can't read.

## Considered Options

- **Keep only the sign-in shim**: rejected. It never finishes, because users who don't sign in are never copied, so the old columns could never be dropped. It also ran an unescaped `ILIKE` scan after every password sign-in.
- **Upsert**: rejected. An update branch could overwrite a backup-code list Better Auth had just consumed.
- **Better Auth's `base32:` secret format**: rejected for the copy. Both formats are exact for every secret we hold, but `base32:` would leave two formats in the table for good, and Better Auth 1.7.7 (6.2) can't read it.
- **Import `better-auth/crypto` in the migration**: rejected. The runner imports every data migration on every boot, so the import would have to resolve in the runtime image forever. The migration copies the crypto, and a parity test in `apps/web` proves Better Auth reads its output.
- **Dual-write so 6.2 keeps working after a rollback**: rejected. A rollback already means restoring the backup, which removes everything 6.3 wrote.

## Consequences

- A wrong `ENCRYPTION_KEY` at upgrade time leaves accounts uncopied rather than turned off. Restoring the key lets the fallback, or the 6.4 copy, finish the job.
- A missing `BETTER_AUTH_SECRET` and `NEXTAUTH_SECRET`, or an `ENCRYPTION_KEY` that is missing or doesn't read as 32 bytes the way the app reads it (32 characters, or hex decoding to 32 bytes), is a misconfiguration, not an unreadable row: when there are setups to copy, the migration stops before it writes anything, so the upgrade fails and runs again once the variable is fixed. 2FA is never turned off for anyone.
- 6.4 must not ship to an instance that skipped 6.3; the upgrade path already guarantees it.
- An account still unreadable at 6.4 keeps 2FA on with no data behind it (fail-closed). It recovers through the documented reset, never by the migration turning 2FA off.

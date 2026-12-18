# Database backups and the practice restore

Phase 5 (12 Dec 2026). Decisions and what is still waiting: `sportclan-v2/test-plan/phase5-early/EARLY_LOG.md` item 4.
Rules (unit-tested with the server): `src/utils/backup.ts`. Tests: `src/__tests__/p5Backups.unit.test.ts`.

Needs the PostgreSQL 16 tools (`brew install postgresql@16`; `PG_BIN` if they live elsewhere).

## 1 · The daily backup

```sh
BACKUP_DATABASE_URL='postgresql://…'   # the database (live: only with Dipak's OK — W-13)
BACKUP_DIR=~/SportClan/backups         # where the files go
BACKUP_KEEP=30                         # optional: the newest N kept (default 30)
npx ts-node scripts/backup/daily-backup.ts
```

- Dumps the `public` schema (every app table, function, trigger, policy) with `pg_dump --format=custom
  --no-owner --no-privileges` to `sportclan-public-YYYY-MM-DD.dump` (India's date), reads it back
  (`pg_restore --list`), writes `….dump.sha256`, then removes the oldest of OUR files beyond `BACKUP_KEEP`
  (nothing else in the folder is touched). A half-written file is never left (`.part` until checked).
- The URL reaches `pg_dump` through `PGHOST` / `PGUSER` / `PGPASSWORD` …, never the command line.
- Exit code 0 = a checked backup was written. On failure it prints `[backup] FAILED: …`, exits 1 and posts to
  `ALERT_WEBHOOK_URL` if set.
- Live (Supabase): Dashboard → Connect → "Session pooler" URI, with the database password, and `?sslmode=require`.
- Daily on the Mac (after Dipak's OK): a launchd job at 03:30 IST running the command above from this folder.

## 2 · The practice restore (into a LOCAL throw-away server only)

```sh
npx ts-node scripts/backup/restore-practice.ts ~/SportClan/backups/sportclan-public-2026-12-12.dump \
  [--compare postgresql://postgres@localhost:54329/sportclan] [--keep]
```

1. Checks the file is a readable dump.
2. Starts its OWN PostgreSQL in a new temp folder, on a free port, listening on its socket only (no network). It
   has no option to restore anywhere else.
3. Adds what Supabase provides that the schema needs: roles `anon` / `authenticated` / `service_role`, stubs for
   `auth.uid()` / `auth.role()` / `auth.jwt()`, and the extensions (`pgcrypto`, `pg_trgm`, `uuid-ossp`; in the
   `extensions` schema when the dump names it — a Supabase dump — else `public`).
4. `pg_restore --no-owner --no-privileges`; any error other than "schema public already exists" fails the practice.
5. Checks the schema — **never row counts**: every table in the dump's table of contents is restored; with
   `--compare` (a database on THIS machine only; anything else is refused) every table, column, index,
   constraint, function, trigger, policy, sequence and view matches.
6. Prints `PRACTICE RESTORE OK` (exit 0) or `PRACTICE RESTORE FAILED` (exit 1), stops the server and removes the
   temp folder. `--keep` leaves it running and prints the `psql` line to look around and the `pg_ctl … stop` line.

## 3 · The local test that was run (12 Dec 2026)

Against `~/SportClan/localdb` only (read-only `pg_dump`, IO-throttled with `taskpolicy -b` because phones were
running). The rows of the big tables were left out with `BACKUP_EXCLUDE_DATA` (their schema is kept) — and of the
tables that point at them, or their foreign keys can't be rebuilt:

```sh
BACKUP_DATABASE_URL=postgresql://postgres@localhost:54329/sportclan BACKUP_DIR=<scratch>/backups \
BACKUP_EXCLUDE_DATA=<the 45 tables in EARLY_LOG.md> taskpolicy -b npx ts-node scripts/backup/daily-backup.ts
taskpolicy -b npx ts-node scripts/backup/restore-practice.ts <scratch>/backups/sportclan-public-2026-12-12.dump \
  --compare postgresql://postgres@localhost:54329/sportclan
```

Result: 83 of 83 tables, 0 errors, schema identical (827 columns, 399 constraints, 307 indexes, 31 functions,
37 triggers, 1 sequence). A first try that left out only the big tables' rows failed on 30 foreign keys — the check
does catch a restore that isn't whole.

## 4 · A real practice (W-17, with Dipak)

Take a live backup (step 1, with the OK), then step 2 on it **without** `BACKUP_EXCLUDE_DATA`, and with
`--compare` pointed at a local database migrated to the same number (the live schema can't be compared directly:
`--compare` is local-only on purpose). Write down the time it took and the file size: that is the restore time to
expect on a bad day.

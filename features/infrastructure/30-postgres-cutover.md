# PostgreSQL production cutover

## Target and topology

Production runs PostgreSQL 16 as its sole database. The repository Compose
file contains no MariaDB service and no `db_data` volume; the legacy
`portal_db` container and its data were removed from the production host on
2026-11-23 after the manual gate was measured (D-64).

| Engine | Compose service | Container | Volume | Role |
|---|---|---|---|---|
| PostgreSQL 16 | `db_pg` | `portal_db_pg` | `db_pg_data` | Active database |

The backend's host environment selects `DB_CONNECTION=pgsql`,
`DB_HOST=db_pg`, and `DB_PORT=5432`. Compose defaults `DB_HOST`/`DB_PORT` to
those PostgreSQL coordinates when the host `.env` omits them. The host `.env`
must not set a non-empty `DB_URL`: Laravel gives it precedence over the
individual `DB_*` coordinates. At startup the backend waits for a Laravel
query on only the selected `DB_CONNECTION` and rejects a stale non-`pgsql`
selection fail-closed (`deployment/wait-for-selected-database.sh`).

## PostgreSQL backup and restore contract

Compose configures neither WAL archiving nor WAL retention for `db_pg`; the
`db_pg_data` volume is not a backup. The ongoing dump schedule lives outside
this repository in `strato-vps` (`proposed/backup.sh`, deployed as
`/usr/local/bin/volume-backup.sh`): Task 1 reads the selector `DB_CONNECTION`
from the host `.env` and runs `pg_dump --clean --if-exists --no-owner --no-acl`
inside `db_pg`, writing `db/portal/portal_db-<DATE>.sql.gz` plus the marker
`db/portal/engine`, which records the engine for the restore. The marker name
is retained from the old dumps; the dumps it describes are PostgreSQL-oriented
(`pg_dump`/`psql`).

The tested restore path is implemented in
`strato-vps/proposed/restore.sh`: stage 4 reads the marker, starts only `db_pg`
on a fresh host, and replays the dump with `psql -v ON_ERROR_STOP=1
--single-transaction`. A drill against real PostgreSQL is the evidence that
counts, not the offline tests: fetch the day's dump from the backup, restore it
into a throwaway database on the running server, and compare row counts and the
table count with the active database, then drop it.

```bash
rclone copyto "pCloud:Backup/strato-v2/db/portal/portal_db-<DATE>.sql.gz" /var/tmp/drill.sql.gz
gzip -t /var/tmp/drill.sql.gz
docker exec portal_db_pg sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -U "$POSTGRES_USER" -d postgres \
  -c "CREATE DATABASE portal_restore_drill"'
gunzip -c /var/tmp/drill.sql.gz | docker exec -i portal_db_pg sh -c \
  'PGPASSWORD="$POSTGRES_PASSWORD" exec psql -U "$POSTGRES_USER" -d portal_restore_drill \
     -v ON_ERROR_STOP=1 --single-transaction -q'
# compare users/photos/galleries/settings/locations/migrations and the table count
docker exec portal_db_pg sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -U "$POSTGRES_USER" \
  -d portal_restore_drill -tAc "select count(*) from information_schema.tables where table_schema=current_schema()"'
docker exec portal_db_pg sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -U "$POSTGRES_USER" -d postgres \
  -c "DROP DATABASE portal_restore_drill"'
```

Measured on 2026-11-22 with `portal_db-2026-11-22.sql.gz` (696 KiB gzip): restore
exit 0; `users/photos/galleries/settings/locations/migrations` =
5/15/1/33/19477/60 in both the drill database and the active `portal_db`; 63
tables in each.

## One-time cutover (completed)

The MariaDB → PostgreSQL switch was a one-time, write-frozen copy, not live
replication. It completed on 2026-11-23 with the manual gate measured on the
production host. The host cutover script, the `portal:db-copy` command and its
CI lifecycle job were removed after completion (issue #511); **no
host-executable forward-copy procedure remains**.

The copy was verified before the switch: exact per-table row counts, exact
`settings` identity by `(key, brand, value)`, table-wide column parity after
value normalization, money sums, sequence headroom, foreign-key sanity and
schema agreement. Laravel migrations owned the PostgreSQL schema; the copy
never inferred types, created tables or migrated schema. Its gzip dump and row
manifest were a one-time backup of the MariaDB source, not the ongoing backup.
A concurrent or unfinished run could not switch partially: the script held one
exclusive host lock and aborted by named phase.

There is no rollback path in the repository: a rollback would be a restore from
a PostgreSQL backup. The legacy MariaDB source was never updated from
PostgreSQL, and non-database state (uploaded files, caches, search indexes,
provider state) retained its own lifecycle.

The copy also bridged MariaDB's `utf8mb4_unicode_ci` semantics (case- and
accent-insensitive, trailing-space-ignoring) to PostgreSQL's case-sensitive
comparisons. The identity contracts that outlived it are the functional unique
indexes of V057–V059 (coupon codes, organization domains, email identity) with
their feature documentation; they preserve the established business identity,
not byte-for-byte MariaDB collation equivalence.

> **MANUAL GATE CLOSED — measured on the production host 2026-11-23.** Before
> the removal, the root-only marker `/var/lib/portal-postgres-cutover/switch-attempted`
> (state directory mode 0700, marker mode 0600) was evaluated: `switch=attempted`,
> `started_at=20261122T065234Z`, and
> `env_backup=/opt/stacks/portal-reisinger-pictures/.env.20261122T065234Z.bak`
> (mode 0600, still holding the MariaDB coordinates, retained as evidence). The
> active host `.env` selects `pgsql`/`db_pg`/`5432`, the offsite engine marker
> `db/portal/engine` reads `pgsql` with `portal_db-2026-11-23.sql.gz` present,
> and the restore drill above is measured (2026-11-22). After
> `./deployment/deploy.sh` recreated the stack (no `restart`) the backend was
> healthy and `GET /api/ping` returned `{"message":"API OK"}`; only then were
> `portal_db` and `portal-reisinger-pictures_db_data` removed and their absence
> verified. The nightly backup source was switched to PostgreSQL-only in
> `strato-vps` (`proposed/backup.sh`, marker retained for old dumps). No in-repo
> command reverts the switch; a rollback would be a restore.

### Stable identity for photographer group assignments

`photographer_gallery_groups` intentionally permits a null `gallery_group_id`
after a referenced group is deleted. Its unique `(user_id, gallery_group_id)`
index therefore is not a complete row identity: SQL unique indexes permit
multiple rows with the same user and a null group. V060 therefore adds an
auto-generated `bigint id` primary key on both MariaDB and PostgreSQL. Existing
rows received distinct generated IDs; no assignments were deleted, merged, or
rewritten, and the existing nullable group behavior and composite unique index
remain unchanged. Application pivot relations ignore the surrogate ID.

## Owner Decisions

### D-49: MariaDB in production, SQLite for tests (superseded by D-64)

Superseded on 2026-11-04 by D-64: production ran MariaDB 11.4 while local development and PHPUnit used SQLite, and that engine divergence with its MariaDB-specific migration SQL and its untested production database behaviour no longer applies. See [PostgreSQL cutover](30-postgres-cutover.md).

### D-64: PostgreSQL 16 is the production engine

**PostgreSQL 16 is the sole production engine**, replacing D-49, in production as well as in local development, CI and PHPUnit; `pdo_pgsql` ships in the runtime image, driver branches stay explicit (`getDriverName() === 'pgsql'`, never a silent MySQL fallback), a migration must build the schema from scratch, a driver-gated skip of a production invariant is a defect, deployed migrations are immutable again from V053 on, email identity is case-insensitive by construction (`lower(email)` plus a functional unique index) and no rollback exists beyond a restore from a PostgreSQL backup. Issue [#8](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/8), [PostgreSQL cutover](30-postgres-cutover.md).

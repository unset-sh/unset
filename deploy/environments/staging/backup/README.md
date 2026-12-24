# Staging backups

A systemd timer on the staging VM runs [backup.sh](backup.sh) each night at 03:30 local time. It saves staging's
data into an encrypted [restic](https://restic.readthedocs.io/en/v0.20.0/) repository on an S3 store.
[restore-drill.sh](restore-drill.sh) proves that a backup can be read back. Both scripts talk to the store through
plain S3 settings, so moving the backups somewhere else changes configuration only.

## What is saved

[targets](targets) lists each data volume of the `unset-staging` project, one per line as `kind name volume
[database user]`:

- `pg`: `pg_dump -Fc` of one database, run with `docker exec` over the container's own socket, so no password is read.
  Once per server, `pg_dumpall --globals-only` also saves its roles.
- `files`: the whole volume. Every container that mounts a `files` volume pauses together before the dumps start and
  resumes once restic has taken the snapshot, so the databases and the volumes are saved at one moment (a chat
  attachment deleted mid-run can't be in one and missing from the other). A trap resumes them on every exit path.
- `skip`: left out, with the reason on the line. `tap-data` is skipped because Tap resyncs from the PDS, and
  `valkey-queue-data` because it only holds short-lived queue work.

| Volume             | Kind  | Holds                                                        |
| ------------------ | ----- | ------------------------------------------------------------ |
| `postgres-data`    | pg    | database `unset`                                             |
| `synapse-data`     | pg    | Synapse's database                                           |
| `plc-data`         | pg    | the test PLC directory (groups' DID histories)               |
| `ozone-data`       | pg    | Ozone's database                                             |
| `pds-data`         | files | the PDS's SQLite files and blobs: members' private data      |
| `group-host-data`  | files | every group's database, blobs and signing keys               |
| `rustfs-data`      | files | the app's objects (chat media, plugin packages, caches)      |
| `personas-*-state` | files | each tester's sign-in, passkeys, browser profiles and memory |

The list is for the release in this commit. While a release with OpenFGA still runs on staging, keep the `targets`
already in `/opt/unset-backup/`: this one leaves out the `openfga` database, and going back to that release needs it.
Copy this one after the first deploy without OpenFGA.

A run makes one snapshot tagged `nightly`, with host `unset-staging`. Dumps sit under `/data/dumps` and each `files`
volume under `/data/<name>`. Then the run keeps 7 daily and 4 weekly snapshots (about 5 weeks) and prunes the rest.
On Sundays it also reads back 5% of the stored data (`restic check --read-data-subset=5%`). When the run succeeds it
writes the time to `last-success`, beside `BACKUP_DIR`. When it fails, it logs one line and exits non-zero, and
`systemctl status unset-backup` shows the failure.

`STAGING_SECRETS_DIR` and Traefik's ACME state are not backed up here. They stay under Alex's own procedure.

## The backup store

[compose.yaml](compose.yaml) runs a second RustFS, `rustfs-backup`. It uses the same pinned image and settings as
[the app's](../../../services/rustfs/compose.yaml), with its own volume `rustfs-backup-data` and its own root key.
Its one bucket, `unset-backups` ([buckets.json](buckets.json)), blocks public access. The store sits on its own
internal network, `unset-backup_backup`, and publishes no port. `backup-account` ([account.sh](account.sh)) makes
the `backup-writer` key, which [writer-policy.json](writer-policy.json) limits to list, get, put and delete in
`unset-backups`.

The backups need their own container rather than a bucket in the app's RustFS. The app's RustFS is paused while
`rustfs-data` is copied, so restic could not write to it, and the backups would end up inside the volume they back up.

## Install on VM646

Alex does these steps as root, after the pull request merges.

1. Make four keys in `STAGING_SECRETS_DIR`, readable by the RustFS user (uid 10001) like `rustfs-access-key`:
   `rustfs-backup-access-key`, `rustfs-backup-secret-key`, `backup-writer-access-key` and `backup-writer-secret-key`.
   Do not reuse any app key.
2. Start the store from the merged commit's checkout:
   `STAGING_SECRETS_DIR=… docker compose -f deploy/environments/staging/backup/compose.yaml up -d`.
   The `backup-account` one-shot should print `Made backup-writer`.
3. Copy `backup.sh`, `restore-drill.sh`, `common.sh` and `targets` to `/opt/unset-backup/` (root, 0700 for the
   scripts). Copy `unset-backup.service` and `unset-backup.timer` to `/etc/systemd/system/`.
4. Make the restic password, `openssl rand -base64 32 > /etc/unset-backup/restic-password` (root, 0600). Store it in
   Alex's password manager as well, because the backups cannot be read without it.
5. Write `/etc/unset-backup/env` (root, 0600):

   ```sh
   COMPOSE_PROJECT=unset-staging
   BACKUP_DIR=/var/lib/unset-backup/dumps
   RESTIC_PASSWORD_FILE=/etc/unset-backup/restic-password
   BACKUP_S3_ENDPOINT=http://rustfs-backup:9000
   BACKUP_S3_BUCKET=unset-backups
   BACKUP_S3_ACCESS_KEY_FILE=<STAGING_SECRETS_DIR>/backup-writer-access-key
   BACKUP_S3_SECRET_KEY_FILE=<STAGING_SECRETS_DIR>/backup-writer-secret-key
   BACKUP_NETWORK=unset-backup_backup
   ```

   `BACKUP_ENV` names another env file, and `BACKUP_TARGETS` another targets file.

6. Run `/opt/unset-backup/backup.sh` once by hand at a quiet time. The first run initialises the repository and copies
   everything, so the PDS, group host and app RustFS stay paused for longer than on later runs. A pause over 60 s
   marks the PDS unhealthy until it resumes.
7. Run `/opt/unset-backup/restore-drill.sh`. It should end with `drill passed`.
8. `systemctl daemon-reload && systemctl enable --now unset-backup.timer`.

First run and drill on VM646: 2026-12-14, snapshot `c82da23c` (35 MiB), `drill passed`; timer enabled.

## The restore drill

`restore-drill.sh` uses the same settings. It restores the latest snapshot, or the one it is given the id of, into a scratch directory beside
`BACKUP_DIR`. Then it:

- starts a scratch Postgres (staging's pinned image) with `--network none`;
- restores each dump with `pg_restore --no-owner --no-acl --exit-on-error`;
- checks that each table's row count equals the number of rows in that table's `COPY` block in the dump;
- runs `PRAGMA integrity_check` on every restored `.sqlite` file with staging's pinned Bun image, also with no network;
- checks that each `files` target restored as many files as `restic ls` lists for it.

At the end it removes the scratch container and directory, adds the snapshot's full id, the time and what it read back to
`drills` beside `BACKUP_DIR`, and prints `drill passed`. The [staging reset](../reset/README.md) asks for that line. It changes nothing in the
running stack. Run it after the first backup and after any change to the targets or the store.

## Restore

A restore puts data back as it was at the snapshot, which drops every write made after it. That needs Alex's decision.

1. List snapshots: `restic snapshots`, with the same repository, keys and password as the scripts use.
2. Restore one into a directory: `restic restore <id> --target <dir>`.
3. Stop the services that use the volume. Load a dump into a fresh database with
   `pg_restore --clean --if-exists -d <db>`, or copy a `files` volume back with its ownership kept. The dump leaves out
   who may enter the database: running the app's migrations (step 5) sets that for its processes, and a login given to a
   person has to be let in again by hand.
4. A restore also brings back members erased after the snapshot. Before restoring, save the DIDs in
   `app.erased_member`, then erase those members again once the restore is done.
5. After loading the app's database and running its migrations, and before the API starts, run
   `bun packages/db/src/access-restore-cli.ts` and then `bun packages/db/src/plugin-restore-cli.ts` with the
   migrator's credentials, as the migrations are. The first ends every sign-in and agent's access, which may have ended
   since the backup. Between them run `bun packages/db/src/level-restore-cli.ts <the database in use before>`, or with `none` if
   that is lost: a page its member closed since the backup then stays closed until they choose again. Every plugin is then off for everyone: the backup may hold an
   approval withdrawn since, and permissions members have taken back since. Approve each plugin that may still run again
   ([how](../../../../docs/plugins.md#approving-a-plugin-and-switching-it-off-for-everyone)), and only from today's
   knowledge of it, not from the backup's rows. Its members then have to accept it again.

**Open item (Alex, 2026-12-14):** a restore must never quietly bring back what someone deleted after the snapshot.
Erased accounts are the clearest case, but deleted pictures, records, chat history and plugin data are the same
problem. Step 4 covers erased members by hand only, and nothing yet re-applies the other deletions. A designed
re-apply step (a log of deletions kept outside the backups, replayed after any restore) is still to be built; until
then, a restore needs that check done by hand before the stack serves members again.

## Moving the backups

Set the five `BACKUP_S3_*` settings and `BACKUP_NETWORK` (empty for a store outside the host) to the new store. Then
start a fresh repository there (`restic init`, which the next backup also does by itself), or keep the history with
`restic copy --from-repo s3:<old endpoint>/<old bucket>`. Neither script changes.

## Risks

- The store runs on the same host as the data. It covers deleted or corrupted data and broken upgrades, but not the
  loss of the host or its disk. An off-site copy needs only the settings change above.
- Backups use disk on the same host. P04's disk alert should watch `rustfs-backup-data` too.
- To roll back, disable the timer (`systemctl disable --now unset-backup.timer`) and stop the store. Nothing in the
  running stack changes.

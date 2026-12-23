# The staging reset

Before the move to the release without OpenFGA, staging starts again with no members: everybody signs in anew. This
folder does it once, on the release that runs before the move, and refuses a database that is already past it.

| File                               | Does                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [reset.sh](reset.sh)               | The command: its checks, then the parts below in order                                               |
| [fresh-backup.ts](fresh-backup.ts) | Whether the named backup is this stack's, from after everything was stopped, and under six hours old |
| [spaces.ts](spaces.ts)             | Deletes the members' unset spaces, inside the PDS's image, on its stopped volume                     |
| [plugin-data.sh](plugin-data.sh)   | Empties the bucket `plugin-data`                                                                     |
| [database.sql](database.sql)       | Empties the members' tables, in one transaction                                                      |
| [common.sh](common.sh)             | What both commands share: which machine, what may run, and keeping writers out                       |
| [restore.sh](restore.sh)           | Goes back: puts every database and volume as the backup has them                                     |

Members, chat included, stay outside from before the backup until somebody says that the new release stays. Only so can
going back lose no message: chat's messages are in the chat server's database, but its sign-ins and passkeys are in
`unset`, its files in the file store and the copies of its keys on the PDS. Going back with all but the messages would leave
messages without their keys and files.

## Before the day

Mark the machine, once and by hand. Both commands refuse any other machine, stack or Postgres server, whatever they are
told, and no setting names another file:

```sh
( umask 077; echo "unset-staging $(cat /etc/machine-id) $(docker exec <postgres container> psql -U postgres -Atc \
  'SELECT system_identifier FROM pg_control_system()')" > /etc/unset-backup/this-stack )
```

Install this commit's `backup.sh`, `common.sh` and `restore-drill.sh` ([backup](../backup/README.md)): the reset asks for the
line that this drill writes. Keep the `targets` that is there.

## Run it

As root on the VM, from a checkout of the reviewed commit.

1. Close the site to members, chat and PDS included, at the edge in front of the VM.
2. Count, if you like. It changes nothing, and works while everything runs; the spaces are counted only while the PDS is
   stopped.

   ```sh
   deploy/environments/staging/reset/reset.sh --target unset-staging
   ```

3. Stop everything in the project but the database containers and `rustfs`, and leave the stopped containers: they say
   when that was.
4. Stop the nightly backup (`systemctl stop unset-backup.timer`) until the site is open again, so that it removes no
   snapshot meanwhile. Run `backup.sh`, note the snapshot's id, and run `restore-drill.sh <snapshot id>`.
5. Count again, now with the backup. It checks all that the reset asks for, and ends with a number that stands for these
   counts and this backup. Read the counts. Then:

   ```sh
   deploy/environments/staging/reset/reset.sh --target unset-staging --backup <snapshot id>
   deploy/environments/staging/reset/reset.sh --target unset-staging --backup <snapshot id> --run --counted <the number>
   ```

It prints numbers, never whose. Before the first deletion it writes down the snapshot's full id, in `move/` beside
`BACKUP_DIR`: from then on this command and `restore.sh` take that snapshot only. While it works, no login but the
superuser's gets into `unset`. Before and after each part it looks that nothing else runs, and that nothing of the stack
started since the command did, even if it stopped again. That is a look, not a lock: do not start or deploy anything
meanwhile. If it stops half way, the logins stay out: do step 5 again, with the new number. The database goes last,
because it says who the members are. Only `reset: done` means that it has ended.

## Keep it, or go back

With the new release up and checked, the site still closed, it is one or the other.

**Keep it:** `restore.sh --target unset-staging --backup <snapshot id> --keep`, then open the site. It refuses unless
the reset has ended. From then on members write to the new release, so `restore.sh` refuses to go back.

**Go back**, to the whole backup, with the old release and its keys. What testers wrote since the backup is lost.

1. Stop everything in the project except the containers of the databases.
2. `restore.sh --target unset-staging --backup <snapshot id>` says what it would do; `--run` does it. It uses the `targets`
   the backup was made with, so keep the old file (it names `openfga`). It first shuts the logins, then saves who has been
   deleted since, because the backup brings them back, and queues their deletions in the restored database. If it stops half
   way, run it again: it starts anew, and adds whoever was deleted meanwhile to the list from the first time.
3. Start the old release: its own commit and its own digests, never the old release on the new data. Its API does the queued
   deletions at its start, in every store, 20 at a time. It needs the chat server and the PDS for that, so start everything.
4. `restore.sh --target unset-staging --backup <snapshot id> --finish` says how many of them are left. Restart the API and ask
   again until none is. Only then open the site.

## What stays

- **Chat**: the chat server, `app.chat_*`, `door.*`, and each member's encrypted copy of their chat keys. That copy lives
  in the member's private space, so such a space is emptied around it instead of deleted. Each ended session is queued
  for chat's sign-out, and the database part undoes itself if one is not or if a chat row changed.
- `app.group_grant` (who may do what in a community), `app.erased_member`, evidence, signing keys, migrations.
- The accounts on the PDS, public records, and spaces of communities and other apps.

It refuses while `app.erasure_pending` has rows: a deletion somebody asked for must finish first. Two counts need a look
by hand: accounts with more than one chat key copy keep two private spaces, and members whose account is on another
server keep the spaces there, which this cannot reach.

## Tests

- `scripts/staging-reset.test.ts`: what both commands refuse, the order, and what a stop half way leaves.
- `packages/db/src/staging-reset.integration.test.ts`: the database part on the old schema.
- `bun run check:staging-reset`: the spaces, on a real PDS. By hand.

# The staging reset

Before the move to the release without OpenFGA, staging starts again with no members: everybody signs in anew. This
folder does it once, on the release that runs before the move, and refuses a database that is already past it.

| File                               | Does                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------- |
| [reset.sh](reset.sh)               | The command: its checks, then the parts below in order                                            |
| [fresh-backup.ts](fresh-backup.ts) | Whether the named backup is this stack's, from after the site was closed, and under six hours old |
| [spaces.ts](spaces.ts)             | Deletes the members' unset spaces, inside the PDS's image, on its stopped volume                  |
| [plugin-data.sh](plugin-data.sh)   | Empties the bucket `plugin-data`                                                                  |
| [database.sql](database.sql)       | Empties the members' tables, in one transaction                                                   |
| [restore.sh](restore.sh)           | Goes back: puts every database and volume as the backup has them                                  |

## Run it

As root on the VM, from a checkout of the reviewed commit, with the backup installed ([backup](../backup/README.md)).

1. Count. It changes nothing, and works while the site is open; the spaces are counted only while the PDS is stopped.

   ```sh
   deploy/environments/staging/reset/reset.sh --target unset-staging
   ```

2. Stop `web`, `indexer`, `graph-worker`, `plugin-worker`, `api`, `tap` and `pds`, and leave the stopped containers: they
   say when the site was closed.
3. Run `backup.sh` and note the snapshot's id. It works with these stopped, and nothing is written after it that the
   reset would take away.
4. Count again and read the numbers. Then:

   ```sh
   deploy/environments/staging/reset/reset.sh --target unset-staging --backup <snapshot id> --run
   ```

It prints numbers, never whose. If it stops half way, run the same command again: the database goes last, because it
says who the members are.

## Going back

After the reset the way back is the whole backup, with the old release and its keys:

1. Stop everything in the project except the containers of the databases.
2. `restore.sh --target unset-staging --backup <snapshot id>` says what it would do; `--run` does it. It uses the `targets`
   the backup was made with, so keep the old file (it names `openfga`) until going back is no longer wanted. It first saves
   who is recorded as deleted, because the backup can bring those people back, and says where.
3. Start the old release: its own commit and its own digests, never the old release on the new data.
4. Delete again everybody in the file of step 2.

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

- `scripts/staging-reset.test.ts`: what both commands refuse, and the order.
- `packages/db/src/staging-reset.integration.test.ts`: the database part on the old schema.
- `bun run with:pds bun test ./deploy/environments/staging/reset/spaces.check.ts`: the spaces, on a real PDS. By hand.

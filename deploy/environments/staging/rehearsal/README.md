# Rehearsal of the staging move

Runs the move to the release without OpenFGA, and the way back, on GitHub's runners with made-up data. It stops at once
anywhere else, since it replaces and deletes whole stacks. The workflow is `staging-rehearsal.yml`: start it by hand, or
give a pull request the label `staging-rehearsal`. Each job's summary lists how long the steps took.

| Job        | What it does                                                                                                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| product    | The chat browser stack of the old release. Two members sign in, set up chat and talk. Then backup, [reset](../reset/README.md) and the new release: a member signs in for the first time again and reads the old messages. Then the backup and the old release: the same again |
| stack      | Staging's own Compose file, from the old release to this one: which containers are left, the two networks that change, the queue's file under the newer Valkey, Tap after its proxy, both sides of the reset. Then back, with every count as before                            |
| migrations | A filled database of the old release takes every waiting migration at once, with 2,000 and with 20,000 members                                                                                                                                                                 |

What they cannot show: Coolify itself, Pangolin and real certificates, Tap reading the PDS again by its public name, plugins,
Ozone, the group host, and how long staging's own data takes.

# K3s staging

A second staging for the refactor, on a three-node K3s cluster that only its own network can reach. It is being built
beside [today's staging](../staging/README.md), which still runs on Docker Compose through Coolify, and shares nothing
with it: it has its own PDS, PLC directory, certificate authority, secrets and synthetic members.

This page is for whoever deploys, checks or repairs it. The addresses and set-up of the machines are kept in the
private infrastructure repositories.

## What does not work yet

- **No chat.** No chat server or chat door runs here, and neither web nor the API has a chat setting. Messages opens a panel that says
  it is not turned on, setup leaves its step out, and health answers do not depend on it.
- **No simulated testers.** They start only where every host name has the label `staging`: [before the names are
  public](#before-the-names-are-public).
- **Mail stays inside** until someone gives it a provider: [Send mail to the outside](#send-mail-to-the-outside).
- **No public address.** The names are in no public DNS, and the certificates come from the environment's own authority.
- **No communities.** The group host runs, but it reads members' PDSs and the site at public addresses only. The API is not
  told of it until [the names have some](#before-the-names-are-public).
- **No backup outside the cluster.** The [nightly backup](#the-backup) stays on a volume in the same cluster. It helps
  after a mistake, a bad upgrade or a damaged database. **It does not help when the cluster is lost: then its data and the
  backup are both gone.** Where a copy outside goes is Alex's decision.
- **Nobody is told when something is wrong.** A check that fails stays in the cluster [to be seen](#look-for-what-needs-someone).
- **One copy of most services**, so [some node failures interrupt it](#when-a-node-stops).

## What runs where

This is a container view, in the [C4](https://c4model.com/diagrams/container) sense: each box is a running workload, and
each arrow points from the one that opens the connection to the one that accepts it. Kubernetes may place any box on any
node, except that Traefik runs on all three. A box with a number runs that many copies.

The first diagram follows a member's request.

```mermaid
flowchart LR
  browser[Browser on the network] -->|HTTPS| edge[Traefik x3]
  edge -->|pages| web[Web x2]
  edge -->|sign-in, records| pds[PDS]
  web -->|product requests| api[API x2]
  web -->|rate limits| queue[(Valkey: queue)]
  api -->|application data| pg[(Postgres x3)]
  api -->|cache| cache[(Valkey: cache)]
  api -->|events| queue
  api -->|pictures| image[Image worker]
  api -->|plugin packages and data| store[(RustFS)]
  api -->|plugin runs| runner[Plugin runner]
  api -->|records and blobs| edge
  api -->|reports, labels on pictures| ozone[Ozone]
  edge -->|moderators sign in, reports from PDSs| ozone
  ozone --> ozonedb[(Ozone Postgres)]
  edge -->|protocol paths, community handles| groups[Group host]
  edge -->|other paths| console[Group host console]
  console --> groups
  api -->|web searches| searxng[SearXNG]
  searxng -->|engines, pictures of results| smokescreen[Smokescreen]
  smokescreen -->|public addresses only| internet[Internet]
```

The second shows what runs without a request, and how identity is resolved.

```mermaid
flowchart LR
  api[API x2] -->|one copy reads events| tap[Tap]
  api -->|writes projections| pg[(Postgres x3)]
  tap -->|reads repositories| pds[PDS]
  tap -->|account documents| plc[PLC directory]
  pds -->|registers accounts, tells of changes in spaces| edge[Traefik x3]
  edge -->|plc name, cluster only| plc
  edge -->|changes in spaces, cluster only| web[Web x2]
  plc --> plcdb[(PLC Postgres)]
  ozone[Ozone] -->|account documents| plc
  groups[Group host] -->|registers communities| plc
  ozone -->|takedowns, repositories| pds
  ozone -->|unset's own identity, cluster only| edge
  api -->|account documents| plc
  api -->|page, graph and plugin event jobs| queue[(Valkey: queue)]
  api -->|plugin runs for events| runner[Plugin runner]
  dns[Cluster DNS] -->|handle questions| names[handle-dns x2]
  names -->|looks up the handle| pds
  pds -->|mail| mail[Mailpit]
  api -->|codes and warnings by mail| mail
```

Here the API does the indexer's work, so no indexer runs: [who reads the public
records](#who-reads-the-public-records). The diagrams leave out DNS lookups, the set-up Jobs, and Tap's and the API's calls through Traefik.

What holds the arrows in place is `app/network.yaml` and `edge/network.yaml`: every pod starts with no connections
allowed, in or out, and each rule opens one path. The plugin runner and the image worker can open none: a plugin asks for
data on the connection the API already opened. `network-test.sh` tries what each may not reach, DNS and its own node
included. Smokescreen alone can open a connection to the internet, for SearXNG: to ports 80 and 443 of public addresses.
It checks each address itself, and the rule refuses private ones once more. The rules leave these openings:

- **DNS.** The pods that look up names ask the cluster's DNS, which passes unknown names on to the network's resolver. A
  pod could send data out inside such questions. The plugin runner and the image worker cannot ask.
- **Nodes.** Kubernetes does not promise that rules hold between a pod and [its own node](https://kubernetes.io/docs/concepts/services-networking/network-policies/#the-two-sorts-of-pod-isolation), and a node may always reach its pods. K3s does hold
  a pod's connections to its node; the test shows it for the pods below.
- **The three databases** may open port 6443 at any address, because CloudNativePG asks the Kubernetes API at the nodes'.

K3s also lets pings (ICMP echo requests) through before it looks at any rule. No rule can close that, so every pod's
`net.ipv4.ping_group_range` names a group range that is empty: a process there gets no ping socket.

Kubernetes starts a new pod about 0.2 s before K3s applies its rules, and a connection opened in that gap stays open.
Five pods therefore start with an init container (`await-policy.ts`) that tries the node's kubelet and the Kubernetes API
until both refuse, which takes about two seconds: the plugin runner and the image worker, which handle what strangers
wrote, SearXNG, which fetches pictures from any site, and the PDS and Ozone, whose own guards are off (below). If the rules never arrive, the pod stays at `Init:0/1`. The other pods
have the gap.

The plugin runner, the image worker, SearXNG and Smokescreen also run as users that are nobody on the node. Like every container of the app and
the edge, theirs have a user above 10000, a read-only root, no capabilities, the runtime's seccomp profile and no
Kubernetes token. Only the pods of the three databases have a token, because CloudNativePG needs one: it reads the
database's own Secrets, its certificate authority's key and its owner's password included, and no others. Each manifest says so itself; `scripts/k3s-staging.test.ts` and the repository scan check it. [The runner's isolation page](../../../apps/plugin-runner/docs/isolation.md)
asks for gVisor on separate nodes before it runs plugins that Unset did not write. No node here has gVisor, so only
Unset's own Hello plugin runs.

Four namespaces separate the parts: `unset` holds the app, `unset-edge` Traefik, `unset-build` the image builder and
registry, and `unset-keys` the generated key material, with no pods.

The image builder is the exception, for as long as a build takes. BuildKit is root in its own user namespace, which makes
it an unprivileged user on the node, and has the capabilities it needs to mount and unpack there. It is not a privileged
pod and keeps the seccomp profile, but AppArmor is off for it. `scripts/scan/trivyignore.yaml` lists the
scan findings accepted for it, and for the edge's port 443, with their reasons and end date.

## Files

| File                                          | What it is                                                                                         |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `app/`, `edge/`                               | The two namespaces: settings, network rules and routes over `../../services/*/kubernetes.yaml`     |
| `cluster-dns.yaml`                            | The environment's names, for the cluster's own pods                                                |
| `builder/`, `images.sh`                       | Builds the images of a commit inside the cluster and serves them there                             |
| `secrets.sh`                                  | Makes the missing secrets, by way of a private temporary folder on your machine                    |
| `deploy.sh`                                   | Applies everything in dependency order; the migration finishes before the API starts               |
| `index-in-api/`                               | The API reads the public records and no indexer runs; one line in `app/kustomization.yaml` adds it |
| `mail/`, `mail-relay.ts`                      | Mail to the outside: added to `app/` only while its Secret exists                                  |
| `backup/`, `app/backup.yaml`                  | [The backup](#the-backup): what is saved each night, and how it is put back                        |
| `restore.sh`                                  | Puts a backup set back, with the site closed ([how](#restore-from-the-backup))                     |
| `app/attention.yaml`                          | Asks every ten minutes whether [somebody has to act](#look-for-what-needs-someone)                 |
| `cluster.sh`, `release.sh`                    | Shared: the one cluster the scripts may touch, and what a complete release is                      |
| `network-test.sh`, `network-control.yaml`     | Shows from the running pods which paths are open and which are refused; `paths.sh` does the asking |
| `public-egress.yaml`, `public-egress-test.sh` | Not applied: a way to the internet for four services, and the check of it                          |
| `exposure-test.sh`                            | Shows which of the nodes' ports answer from where it runs                                          |
| `postgres-log-test.sh`                        | Shows that slow and refused statements stay out of the database logs                               |
| `local/`                                      | Not in Git: the cluster's identity, the releases and the rendered manifests                        |

## Before you start

Check these once for a cluster, and again after a change to its machines. Without the first two, start nothing here.

1. **Port 443 of the nodes is open to your own network only.** The edge takes every address that is not a pod's, so the
   host firewall or the router decides. From a machine in another network: `./exposure-test.sh outside <each node's address>`.
2. **Port 30500 of the nodes answers the nodes only.** It is the image registry, without a password or TLS: whoever reaches
   it can read every image and fill its disk. Pods name images by digest, so nobody can swap one there. A network rule cannot close it, because its callers arrive with a node's
   own address. From an ordinary client: `./exposure-test.sh`. `images.sh` runs this check too and builds nothing if it fails.
3. **K3s with its network policies on, the CloudNativePG operator, and a default storage class that keeps a copy of each
   volume on every node.** Here that is Longhorn with three copies. K3s's own `local-path` would tie each volume to one node,
   and [When a node stops](#when-a-node-stops) would no longer be true.
4. **K3s encrypts Secrets in its store** ([`secrets-encryption: true`](https://docs.k3s.io/security/secrets-encryption)).
   On a server node, `k3s secrets-encrypt status` says `Enabled`. Without it, a copy of the store or a snapshot shows every
   secret. The key lies on the same disk, so a copy of the whole disk still does.
5. **The scripts know this cluster.** `./cluster.sh pin <context>` records the kubeconfig's context and the cluster's
   identity in `local/cluster`. Every script, `smoke.ts` included, stops before its first change when it meets another.
   For anything by hand, use `./cluster.sh kubectl` with the usual arguments: it makes the same check first.

`exposure-test.sh` reports and changes no firewall. Its result holds for the place it ran from.

## Deploy

You need `kubectl`, `jq`, `openssl`, `bun` and the cluster's kubeconfig. From this folder:

```sh
export KUBECONFIG=<the cluster's kubeconfig>
./images.sh          # builds HEAD, or the commit given
./deploy.sh          # deploys HEAD, or the commit given; safe to run again
```

Neither uses uncommitted changes. `images.sh` builds in the cluster, keeps the images in its own registry and writes their
digests to `local/releases/<commit>`. `deploy.sh` needs all six digests, takes the manifests and set-up scripts from the
same commit, and checks every image reference before it applies anything. Only the scripts of this folder and the
secrets come from your checkout. One build and one deployment run at a time.

`deploy.sh` waits for each step: data services,
the identity services and Traefik, the database migration, then the API and the rest. It ends with
`Deployed <commit>`. When a commit changes the lexicons, it also publishes them to this environment's PDS and restarts the
PDS, because sign-in reads the permissions there.

The API's two copies are replaced one after the other, except when the commit takes turns at a member's data in another
way than the running API does ([0026](../../../docs/decisions/0026-long-work-holds-a-lease.md)): two such copies do not
see each other's turns. The API's manifest names its way (`unset.sh/member-locks`). When the running one has another name,
or none, `deploy.sh` stops both copies, waits until they are gone and only then starts the new ones, so the site answers
with errors for a minute or so. The first commit with migration `20261223000500_work_lease` is such a change, and so is
going back to one from before it. The name changes too when a running copy would save something where the new ones do
not read it, as with a look saved in the page (`page-look`,
[0032](../../../docs/decisions/0032-a-look-is-part-of-its-page.md)), or would show what the new ones hide, as with a
sender hidden in Postgres (`inbox-choices`,
[0031](../../../docs/decisions/0031-the-inbox-reads-what-a-member-hides-from-postgres.md)) or an event a member was told
of already or that was taken back (`notice-events`,
[One event, one notice](../../../docs/protocol/notification-settings.md#one-event-one-notice)), or lets through what
the new ones refuse, as with a session whose browser did not use it within its hour (`first-use`) or a deletion that
stopped part-way (`deletion-begun`). Use this `deploy.sh` for going back too: that
commit's own does not stop them.

Some migrations take away what a running API relies on. The manifest has the number of the last one like that
(`unset.sh/schema`), and when the running copies have another, or none, `deploy.sh` stops both, and the indexer where one runs, before it migrates. The site is then away until
the new copies are ready, and stays away if the migration fails: correct it and run it again. The first is
`20261223175205`, which takes the foreign key that earlier copies sign browsers out by. After `20261224084000` earlier
copies would leave the proof that a member wants one version of a page or card on another
([why](../../../apps/api/docs/domains.md#a-repo-put-back-to-an-earlier-state)). Whoever adds such a migration
puts its number in [kubernetes.yaml](../../services/unset/kubernetes.yaml) and at the end of `schemas` in
[restore.sh](restore.sh), in the same commit.

The manifest also names where the API's plugins come from and that an operator approves them (`unset.sh/plugin-source`).
When that name differs, in either direction, both copies are gone before the script changes a Secret, a setting or the
database, because the earlier copies may still read what goes. The site is then away until the new copies are ready,
several minutes, and stays away if the deployment fails half-way: correct it and run it again.

### Keep room on the nodes

Each node here has two disks: the system disk, which holds the unpacked images, and the volume disk, which holds a copy of
every volume. Measured on one build of six images, and by removing 63 old ones from one node:

| Where                      | What one commit takes                                                                      | When it goes                                  |
| -------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Volume disk, each node     | About 4 GiB while `images.sh` runs, and 12 GiB that Longhorn must still be able to promise | When the build ends                           |
| Registry volume, each node | About 0.14 GiB, of 20                                                                      | Never: nothing deletes images there           |
| System disk                | About 0.8 GiB on every node, because each keeps all our services' images                   | When the kubelet clears old images, or you do |

- **Keep 10 GiB of the system disk free on each node,** and look before each deployment: `df -h /`. The kubelet starts to
  delete unused images only when the disk is 85 per cent full, and stops pods to make room when 5 per cent is left
  (https://kubernetes.io/docs/concepts/architecture/garbage-collection/, and this cluster's own kubelet settings).
- **Keep 12 GiB for Longhorn to promise.** It counts the full size of each volume, not what is in it, and also volumes that
  nothing uses. With less, the builder may get no volume, and then `images.sh` gives up after five minutes. Longhorn's
  own page shows it per node, as does `./cluster.sh kubectl -n longhorn-system get nodes.longhorn.io -o yaml`.

To make room on a system disk, remove images on that node, never in the registry, so that each can be pulled again:

1. Note the digests in `local/releases/` of the commit that runs and of the one you would go back to. Keep those.
2. List this environment's images, and what containers use: `sudo crictl images --digests --no-trunc | grep /unset/` and
   `sudo crictl ps -a`. Keep what a container uses, a finished one included.
3. Remove the others one by one, by full name: `sudo crictl rmi localhost:30500/unset/<name>@sha256:<digest>`. Do not use
   `--prune`: it takes the images of the way back too.

## Check it

```sh
./network-test.sh
./postgres-log-test.sh
(cd ../../../apps/web && NODE_IP=<a node> bun e2e/k3s-staging/smoke.ts)
```

`network-test.sh` prints `ok`, `WRONG` or `UNCLEAR` for each path. A closed path is `ok` only if something else gets through
to the same address at that moment, so it puts a pod without limits on each node (`network-control.yaml`) and removes it
again. It also names each network rule that is in the cluster and not in these files, or the other way round: `deploy.sh`
applies rules and removes none. Delete a rule that is left over by its name. `postgres-log-test.sh` sends each database slow and refused statements with a made-up password verifier and DID, and
fails if one reaches a log, or if a statement was not refused with the expected SQLSTATE. Statements are not logged, so no
log names a slow query either.

A refused statement is not in the database's log, because its error quotes the key or row, such as a member's DID. Look
in the log of the API, or of the indexer where one runs: each writes `database.refused` with the SQLSTATE
(https://www.postgresql.org/docs/18/errcodes-appendix.html) and the constraint. The first of a kind is written at once,
and those that follow as a `count` each minute. A failed migration writes
`migrate.failed` with the SQLSTATE. `log_error_verbosity: terse`, which removes the detail on Compose, does not help here:
CloudNativePG fixes the log to `csvlog`, and Postgres writes the detail there at every setting.

`log_min_messages: log`, which does this, also leaves out Postgres's warnings and the errors of its own background work,
such as a failed vacuum. What ends a session or the server is still logged. To look for the rest, set it to `warning` in
`../../services/postgres/kubernetes.yaml` for as long as you need it, and treat the log as holding members' identifiers.

The log can still hold a value when a Postgres process crashes: the server logs the statement that process was running,
up to its first 1,024 bytes. Treat these logs as private, and replace a role's password if a crash was logged while it was
being set.

Kubernetes gives a log no age limit: the kubelet starts a new file at a size only
(https://kubernetes.io/docs/concepts/cluster-administration/logging/), so a quiet container's lines would stay for months.
Each node therefore needs a daily job. **It is prepared, not installed yet**, so nothing limits the age of these logs today.
The role `container_logs`, for the playbook that sets up the nodes, will start a new file for every running container each
day and delete those closed 29 days ago or more. `kubectl logs` then shows a day at most; older files are in `/var/log/pods`
on the node. A backup of a node's system disk keeps its logs for longer.

`smoke.ts` signs up a new member on the PDS, confirms the mailed
code, makes a profile with a picture, opens it signed out, signs in again, uses a plugin, searches the web, and writes a
record straight to the PDS until it shows on the page. The search asks real engines, so it needs the internet, and an
engine may refuse this address. It also sends the one picture on staging's list of known abuse, which is synthetic, and
a report as a member and as a visitor, and asks Ozone whether each arrived. Of the group host it checks only that it answers.
It leaves the member, a second account and three reports behind. Set `BROWSER` to a Chromium when Playwright has none.
Many runs close together meet the app's own sign-in limit and the edge's limit on reports, which each node counts alone,
and more than two pictures at once are told to try again.

### Look for what needs someone

```sh
./cluster.sh kubectl -n unset get cronjobs -o custom-columns=NAME:.metadata.name,LAST:.status.lastScheduleTime,LAST_GOOD:.status.lastSuccessfulTime
./cluster.sh kubectl -n unset get jobs --field-selector status.successful=0
```

`attention` asks each copy of the API, and of the indexer where one runs, every ten minutes, whether somebody has to act,
and whether one of them [reads the public records](#who-reads-the-public-records)
([the signs](../staging/README.md#health-metrics-and-alerts)). When a sign lasts over three minutes the Job fails, and
`./cluster.sh kubectl -n unset logs job/<name>` says which. The last three failed Jobs of each kind stay, so an old one can
be there after all is well again: compare `LAST_GOOD` with `LAST`. It does not cover
the certificates of web and the image worker, or the backup, whose own Jobs show here.

## The backup

Each night at 03:00 UTC, with the images and rules of [Compose's backup](../staging/backup/README.md): restic, encrypted,
into a store of its own. At 04:30 the night's four snapshots are named together as one **set**, if all four were saved
within an hour of each other, that night. 7 daily and 4 weekly sets are kept, and the store is checked. That Job fails, and stays to
be seen, when the newest set is older than 26 hours or the store's volume is 70% full.

| Saved                                      | Holds                                                               |
| ------------------------------------------ | ------------------------------------------------------------------- |
| `backup-databases`                         | the app's Postgres with its roles, the PLC directory's and Ozone's  |
| `backup-pds`                               | accounts, repositories, their signing keys and pictures             |
| `backup-group-host`                        | the communities' repositories, pictures and signing keys            |
| `backup-rustfs`                            | plugin packages and what plugins stored                             |
| Not saved: Tap, the queue Valkey, registry | read again from the PDS, short-lived, and built again from a commit |
| **Not saved: the Secret `material`**       | the keys below, which must be kept outside the cluster by a person  |

**Without `material` (namespace `unset-keys`) a backup is of little use on another cluster.** `backup_password` opens the
backup itself. `seal_keyring` opens the members' stored sign-ins, `pds_plc_rotation_key` changes the accounts' identities, and
`ozone_signing_key` and `service_signing_key` are who the services are. The backup does not hold them, so that a copy of
it alone opens nothing.

Compose pauses the containers while it copies. Kubernetes cannot, so each SQLite file is copied in one read
transaction while its service runs, and pictures are saved after the databases that name them. Each database is whole,
but the targets are not of one moment: a restore can show a post in one that another has not heard of. A picture deleted
while the copy runs can be missing from it although its post is there: a reader sees the post without the picture.

**Where it goes** is the one setting `RESTIC_REPOSITORY` in `app/backup.env`. For a store outside: put its address there and
its key into `material` as `backup_writer_access_key` and `backup_writer_secret_key`, and give the pods `backup`,
`backup-databases` and `backup-deletions` a way to it in `app/network.yaml`, which has none.

Run one by hand with `./cluster.sh kubectl -n unset create job <name> --from=cronjob/backup-pds`.

### Accounts deleted after the backup

A restore brings back who was deleted after it was made. `backup-deletions` saves the list of accounts deleted in the
last six weeks: their DIDs and nothing else. A restore takes that list once more after
everything that writes has stopped, and queues each of them for deletion again before the API starts. The edge stays
closed until the last of them is deleted. A list says how many it holds, so an empty one is not a missing one. A list goes
back six weeks, so an older set is refused.

It also runs by itself every hour, at a quarter past, for a database that is lost: then no last list can be taken. **An
hourly list still misses up to an hour of deletions, and more when a run failed.** Who left since the newest one comes back,
and nobody can tell who that was. That no deletion is lost is a condition for real members, and this does not meet it.

**During a restore every backup is paused,** this one too, so that no list read from a database half put back becomes the
newest one. `restore.sh` pauses them, `deploy.sh` keeps them so, and `open` starts them again once all its checks have passed.
Outside a restore `deploy.sh` says nothing about it: a backup that you paused by hand stays paused until you start it, or
until a restore opens. See which are paused: `./cluster.sh kubectl -n unset get cronjobs`.

Single things a member deleted, such as a post, a picture or what a plugin stored, come back too, and nothing deletes them again.

### Restore from the backup

It drops everything written since the backup, so it needs Alex's decision. It always takes a whole set. Nothing is served
until deletions, sessions and rights are settled, and whatever fails or cannot be read stops it with the site closed.

1. `./restore.sh start r1`, or `./restore.sh start r1 2026-12-24` for the last set of that day. `r1` is a name you choose. It
   closes the edge, stops everything that writes, pauses the backups and waits for running ones, takes the last list of deleted accounts, and
   loads the set into new databases and volumes beside the old ones. Only when every row count matches does it switch.
2. `./deploy.sh <commit>`. It starts everything on what was restored. The edge stays closed.
3. `./restore.sh open`. It starts the backups again and opens the edge once no deletion is due, no earlier session is left, the API's keys open every
   sealed value and [the health look](#look-for-what-needs-someone) was once without a finding. When it says what is still
   wrong, wait or put that right, and run it again. **From the moment it opens there is no way back.**
4. When you are sure, delete what was replaced. `open` prints the names. **It still holds members who have left since.**

- **It broke off while loading:** nothing was switched. Start again with another name.
- **It broke off after "Switches":** run the same `start` again.
- **You want the old state back,** at any time before `open` has passed its checks: `./restore.sh back`, then steps 2 and 3.
- **It broke off while opening:** run `open` again. Nothing else is allowed then, since members may be back.
- **It says "a restore is under way":** each step allows only some commands ([`restore-state.sh`](restore-state.sh)).
  `deploy.sh` asks there too. An older commit's own `deploy.sh` does not, so do not run one during a restore.
- **It says that the keys do not open everything:** put the keys of the backup's day into `seal_keyring` beside today's, deploy,
  and run `open` again. If they are gone, `RESTORE_WITHOUT_KEYS=yes ./restore.sh open`: what stays closed is lost.
- **It says that a deployment or a restore runs,** after one was cut off: delete the ConfigMap `deploy-lock` as it says.
- **The database is lost:** `./restore.sh start-lost r1` in place of `start`. Only you can say so: a new, empty database looks
  whole too. It asks what stands there now for nothing, and takes the newest list that is younger than the backup and names
  somebody, or none, and says which. Who left after that comes back, and who closed their page since has it open again.
- **On a new cluster** deploy first, so that there is something to restore beside, and then `start-lost`.

Use the same checkout and the same `local/` as the last deployment: `restore.sh` applies the manifests that one wrote there.
Nobody starts a backup by hand, or takes the pause off one, until the edge is open.

What it ends, because the backup may hold one that was ended since: every sign-in and every one under way, open confirmation, stored sign-in at a
PDS and agent's consent in the app; every session, app's grant and app password on the PDS and the group host; every
plugin, until it is [approved again](#approve-a-plugin-or-switch-it-off). Members sign in again, with the same account, passkeys and second factor. The app
still tells each server that the sign-ins it gave are over, for a day.

Whose account deletion had begun without being finished still sees that, and confirms again to finish it. One that began
after the backup, and had not come to what unset keeps itself, is not known any more: the member asks for it again.

**Search is thin at first.** The public index is emptied of what the network can say again, so that nobody is shown who was
suspended or closed since; who was closed at the backup stays so. Tap then reads every account afresh. Until it has, people
search finds only whom it has read, and counts and lists are short. A member's page opens as soon as its own record was read.
How long that takes depends on the number of accounts and was not measured on a real site. In the first two minutes the
health answer says `"indexWaiting":0` although nothing was read yet. After that, Tap is through when it keeps saying so and
people search finds members again. Only the copy that reads says it, one of the API or the indexer:

```sh
for pod in $(./cluster.sh kubectl -n unset get pods -l 'app in (api, indexer)' -o name); do
  ./cluster.sh kubectl -n unset exec "$pod" -- bun --no-env-file -e \
    'console.log(await (await fetch("http://127.0.0.1:8081/health")).text())'
done
```

**A page can stay closed until its member writes again.** Where a member deleted a record between the night's copies of the
PDS and of the database, the restored PDS is older than what the app knows, and an older state never opens a page.

The edge may open before that, but `restore.sh open` refuses while what waits has not become fewer for 15 minutes
(`indexBehindS`), as it can while many accounts are read: wait and run it again.

**Who sees a page.** The PDS comes back with each page at the level it had at the backup. The database that is replaced
still knows what members chose since, so every page that is not public there, or not confirmed yet, stays closed until its
member chooses again,
and a card they closed in the app since stays hidden in its older versions. Every other page is shown only once its record
has been read again. **If that database is lost, those choices are lost with it:** a page that was public at the backup is
public again. Tell all members before you open the edge, by e-mail or wherever they can read it: "We had to restore a backup of <time>. What
you changed since is gone. Please look at who can see your profile and each card, before anything else. If you let search
engines or AI search show your page, please choose that again."

**Search engines and AI search** get only the pages that were open to them both at the backup and in the database that is
replaced. If that is lost, it is off for everybody.

**What it cannot settle.** These are as they were at the backup, and nobody can tell from it what changed since:

- On the PDS: passwords, e-mail addresses and the second factor by e-mail. Somebody who changed a password because it
  was known to another has the old one again. Tell the members to change it.
- In the app: a passkey or second factor removed since is back.
- For members on this PDS: a block, an unfollow and anything deleted since are undone. So is a level chosen in another app,
  and the PDS gives a page's old public record to whoever asks it directly, or shows it in another app, until its member
  chooses again.
- An account deleted on the PDS alone, and what moderators decided since: takedowns must be made again.
- Somebody who deleted their account and signed up again under the same DID is deleted again.
- On the group host: who was let in or put out of a community since, and which apps are told of changes in a space. A pass
  for a space that it gave out after the backup goes on until it runs out.
- An access token that the PDS gave out before goes on until it runs out, two hours at most. The edge is closed meanwhile
  for as long as the restore takes, not longer.

**Limits.**

- The backup's store is in the same cluster, and traffic to it inside the cluster is not encrypted. It is lost with the cluster until there is a
  place outside.
- The key that saves can also delete. One that cannot delete could still write over what is there, so two keys would
  protect little; only a store with versions of its own would.
- A failed Job is seen by whoever looks. Nothing sends it anywhere.
- The four targets are copied one after the other, not in one moment.
- Whoever can write to the store can write a set or a list: neither is signed.
- The levels of a page that no database knows are read from its record, which on another PDS may be older than the member thinks.

#### What has been tried

- **In Docker, all of it,** restic included: `bun run check:k3s-backup`, from the repository
  root, with made-up members and a PDS that goes on writing. Run it after a change to the backup.
- **On this cluster, `restore.sh` and `deploy.sh` whole, but without restic,** whose image no node had: on 23 December 2026 in
  namespaces of its own, with a plain copy in restic's place, six made-up members, and the real API, web, indexer, Tap and PDS.
  - It was killed while loading, while switching, on the way back, and at `opening`, both after a restore and after a way
    back. Each time `deploy.sh` and every other step were refused and the edge stayed closed. The first needs a new name;
    the others went on with the same command.
  - The API deleted by itself the account that had left after the backup.
  - Nobody was signed in afterwards, in the app or on the PDS, whose sessions of before were refused.
  - A page closed after the backup was public on the restored PDS and stayed closed to visitors. The other pages opened once
    Tap had read them, about a minute and a half after the indexer started.
  - `back` brought the state of before, and `open` opened it.
  - `start-lost` restored and switched with the old database still there, and turned search engines off for everybody.
  - On 24 December once more through to `open`, with the API as the reader ([index-in-api](index-in-api/)) and two copies of
    it: one read and the other waited, the index was filled again within a minute of the deploy, and no indexer ran.
- **Not tried:** any of this with restic's image from GitHub, pinned since (in Docker it was the one from Docker Hub, with the
  same program), restic's own steps and the store on this cluster, a community on the restored group host, a grant ended at a
  real server, `start-lost` through to `open` or with a database that is really gone, and any amount of data like a real site's.

## Open it

None of the names is in public DNS. Point `k3s.unset.sh`, `k3s.unset.ac`, `ozone.k3s.unset.ac`, `groups.k3s.unset.ac` and the handles `*.k3s.unset.name` at any node
on the client, and give it the environment's CA:

```sh
./cluster.sh kubectl -n unset get configmap public-keys -o jsonpath='{.data.edge-ca\.crt}' > local/edge-ca.crt
curl --cacert local/edge-ca.crt --resolve k3s.unset.sh:443:<a node> https://k3s.unset.sh/health
```

The PDS wants an invite code, which `smoke.ts` shows how to make. Its mail and the API's stop in Mailpit:
`./cluster.sh kubectl -n unset port-forward deploy/mailpit 8025`.

## Before the names are public

Today only Smokescreen can open a connection to the internet, and communities do not work: the group host accepts public addresses and
publicly trusted certificates only, for the site's documents and members' PDSs alike, and has no setting for others. On
the day this environment gets public names and certificates, and only if the owner has agreed to the first step:

1. Read `public-egress.yaml` and apply it by hand: `./cluster.sh kubectl apply -f public-egress.yaml`. It opens https to public
   addresses for the API, the PDS, Ozone and the group host, the services that have it on Compose, and to no private one.
2. Prove it: `./public-egress-test.sh <router>:<port> <another machine>:<port> <the network's own public address>:<port>`. If
   a line says `WRONG`, take the rule away again: `./cluster.sh kubectl -n unset delete networkpolicy public-egress`.
3. Remove `PDS_DISABLE_SSRF_PROTECTION` and `OZONE_DEV_MODE`: with a way out, the network rules no longer stand in for them.
4. Set `GROUP_HOST_URL=https://groups.k3s.unset.ac` in `app/api.env`, or the name it has by then, and deploy.
5. If the simulated testers should come too, choose names with the label `staging` in each, such as `staging.example.org`
   and `.staging.example.net`. [Their guard](../../../apps/personas/src/guard.ts) refuses all others, today's included, and stays as it is.
   They still need manifests, and a way in for the bots that steer them.
6. Before anyone else is let in, go through this list with made-up members. Stop at the first that fails.

| #   | Do this                                                            | Expect                                                                               |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| 1   | Member A founds a community                                        | It gets a handle under the community domain, and A is its admin                      |
| 2   | Open that handle's `/.well-known/atproto-did`                      | The community's DID, also from outside the network                                   |
| 3   | A tries to found another straight at the group host, without unset | Refused: only unset admits founders                                                  |
| 4   | Member B joins an open community, then leaves                      | B is in the member list, then not                                                    |
| 5   | B asks to join one that admits by request, and A lets B in         | B reads nothing for members before, and does after                                   |
| 6   | A adds a card and a picture to the community's page and saves      | A visitor sees both, and the picture loads                                           |
| 7   | A makes a tab for members only                                     | B sees it; a visitor and a member of another community do not, by its address either |
| 8   | A removes B, and B reloads the open tab                            | B reads nothing of it on the next request                                            |
| 9   | Restart `statefulset/group-host` and open the page again           | The page, its members and its picture are as before                                  |

## Send mail to the outside

This is off. Mailpit catches every message and has no way out. Switched on, it still catches every message, and also
passes on those to the addresses you list, through a mail provider: Mailpit's
[auto-relay](https://mailpit.axllent.org/docs/configuration/smtp-relay/), read for v1.35.1. All others stay inside, so the
made-up members never write to anyone. Only Mailpit gets the provider's login.

You need an account with a provider that takes mail on port 465 (TLS) or 587 (STARTTLS), and a sender address it lets
that account use. Put three files in a folder outside the repository:

- `url`: `smtps://<user>:<password>@<host>` for port 465, or `smtp://…` for 587. Write `@`, `:`, `/` and `%` in the user or
  password as `%40`, `%3A`, `%2F` and `%25`.
- `from`: the sender, one plain address. Every message to the outside carries it, and `[staging]` before its subject.
- `recipients`: the addresses that get their mail, one on each line. Ask these people first.

```sh
./cluster.sh kubectl -n unset-keys create secret generic mail --from-file=url=<folder>/url \
  --from-file=from=<folder>/from --from-file=recipients=<folder>/recipients
./deploy.sh <the deployed commit>
```

`deploy.sh` stops if one of the three is not as described. Then delete the folder, and let one of the listed people ask
for a code. If nothing arrives, `./cluster.sh kubectl -n unset logs deploy/mailpit` holds what the provider answered: the
app is told that a message was sent once Mailpit has it. The network rule opens 465 and 587 at every public address,
because a rule cannot name a host.

To change a value, delete the Secret `mail`, create it again, run `deploy.sh`, and then
`./cluster.sh kubectl -n unset rollout restart deploy/mailpit`, because a running Mailpit does not read it again. To switch
it off, delete the Secret and run `deploy.sh`: that takes the login and the way out away.

## Who reads the public records

Members' public records reach the site through Tap. Here the API reads them and compares them with members' PDSes, and
the separate indexer is not started. One line in `app/kustomization.yaml` is the setting:

```yaml
components: [../index-in-api]
```

> **Ask Alex before real members come.** He decided on this for made-up accounts only. This environment starts empty, so
> nothing was taken over from a running index. Real members need his yes (decision 4), here and on Compose, where the
> indexer still reads.

**One copy reads at a time.** Each copy of the API asks Postgres for the same lock, and so does the indexer. The one that
has it reads, and the others wait. When it stops or its connection ends, another takes over, and Tap sends it whatever
was not confirmed. What the first may still be writing is refused.

**See who reads.** One copy says `"indexReader":1`. `indexSilentS` is for how many seconds Tap has not answered it, and
`indexFailing` is how many events could not be stored:

```sh
for pod in $(./cluster.sh kubectl -n unset get pods -l app=api -o name); do
  ./cluster.sh kubectl -n unset exec "$pod" -- bun --no-env-file -e \
    'console.log(await (await fetch("http://127.0.0.1:8081/health")).text())'
done
```

**Switch back to the indexer.** Remove the line, commit, and build and deploy that commit. The indexer starts, waits until
the last copy of the API that reads has stopped, and goes on where it was. The API then has neither Tap's password nor the
login that writes the index, and nothing is compared with the PDSes any more. Put the line back to switch again. Nothing
needs to be emptied or read anew either way. `network-test.sh` looks for the paths of whichever way is deployed.

## Differences from Compose

- **The PDS's SSRF guard is off** (`app/pds.env`). It refuses private addresses, and here every name has one. The PDS's
  network rule lets it open connections to the edge, Mailpit and the cluster's DNS only, and it starts once the rule holds. With a public address, remove the setting.
- **Ozone runs in its development mode** (`app/ozone.env`), for the same reason and held the same way: in the pinned version the
  mode switches off only its guard against private addresses and its demand for https. Its rule leaves the PDS, the PLC
  directory, its database, the edge and DNS. With public addresses, remove the setting.
- **Handles are verified by DNS** that `../../services/atproto/handle-dns.ts` answers from the PDS, because the API's
  egress guard refuses the private address an HTTPS check would reach. The guard itself is unchanged.
- **The visitor's address** is the connection's, as Traefik sees it; nothing sits in front. The limit on password tries
  at the PDS counts by it: 6 at once and 2 a minute at each node, because each node's edge counts alone. The three
  together allow no more than staging's one. With another number of nodes, change it in `edge/routes.yaml`.
- **Two copies of web and of the API.** Each edge pod keeps to one copy of web, whose session answers live ten seconds in
  its own memory. Each copy of the API can open 20 connections, and the `backend` role may hold 112: enough for two
  new copies and two that are still stopping. With everything else that connects, CloudNativePG included, that adds up
  to 122 of the 200 Postgres admits. A rollout stops the second copy 50 seconds after the first new one is ready, so
  that there are seldom more than three. It takes about 100 seconds longer than the copies need to start; so does
  going back to an earlier commit.
- **Between nodes** the pod network is not encrypted. Postgres, Valkey, the API and the image worker use TLS
  themselves; the edge to web and the PDS, the API to the plugin runner, RustFS and SearXNG, SearXNG to Smokescreen, and Tap's
  connections do not.

## Moderate

[Ozone](../../services/ozone/README.md) runs here with staging's image and settings. Nobody can sign in to it until you say who
moderates, by DID, which survives every later deployment:

```sh
./cluster.sh kubectl -n unset create configmap ozone-team --from-literal=OZONE_ADMIN_DIDS=<did>,<did>
./cluster.sh kubectl -n unset rollout restart deployment/ozone
```

Restart it the same way once after the first deployment of a commit that changes unset's own DID document
([why](../../services/ozone/README.md#reports-in-unsets-own-name)).

They sign in at `https://ozone.k3s.unset.ac` with their account here. Then set the priority of child-safety reports once
([how](../../services/ozone/README.md#child-safety-reports-go-first)).

A cluster from before Ozone has an edge certificate without its name. `secrets.sh` replaces no certificate, so take the old
one out first, and restart the edge after the deployment:

```sh
./cluster.sh kubectl -n unset-keys patch secret material --type=json \
  -p '[{"op":"remove","path":"/data/edge.crt"},{"op":"remove","path":"/data/edge.key"}]'
./deploy.sh
./cluster.sh kubectl -n unset-edge rollout restart daemonset/traefik
```

## Approve a plugin, or switch it off

Nobody logs in as `plugin_operator` here: `secrets.sh` gives the migration an empty `pg_plugin_operator_password`, and the
commands below run as `migrator`. To give that login a password, put one of at least 16 characters under that name in
`material` (namespace `unset-keys`) and run `deploy.sh`; empty it there again to take it away
([why empty and not gone](../../../docs/plugins.md#approving-a-plugin-and-switching-it-off-for-everyone)).

The API offers the plugins in its image (`PLUGIN_SOURCE=bundle`), each only once its package id is approved in the
database, so on a new cluster, in a new database, and after a deployment with another version of one, it is off until this is done. The id is
its `hash` in `packages/plugins/approved.json` of the deployed commit. [What the two commands do](../../../docs/plugins.md#approving-a-plugin-and-switching-it-off-for-everyone).
This runs one of them as the `migrate` Job runs, with its image and login; for `off`, leave out the id:

```sh
./cluster.sh kubectl -n unset get job migrate -o json | jq '{apiVersion, kind,
  metadata: {name: "plugin-switch", namespace: .metadata.namespace},
  spec: {backoffLimit: 0, template: {metadata: {labels: {app: "migrate"}}, spec: (.spec.template.spec
    | .containers[0].args = ["/app/packages/db/src/plugin-switch-cli.ts"] + $ARGS.positional)}}}' \
  --args -- on did:web:unset.sh hello <package id> --by <your name> --reason "<why>" > local/plugin-switch.json
./cluster.sh kubectl -n unset delete job plugin-switch --ignore-not-found
./cluster.sh kubectl apply -f local/plugin-switch.json
./cluster.sh kubectl -n unset logs -f job/plugin-switch
```

It prints `on, change <number>`. `smoke.ts` uses the Hello plugin, so approve it first.

## When a node stops

Two cases differ. **A drained node** (`kubectl drain`, before maintenance) hands its pods over in order: this was tried on
two nodes, one after the other, and nothing was lost. **A lost node** stops without a word. That has not been tried here,
and what follows about it is what the parts promise by their documentation.

### After a drain

| Part                        | From the new pod until it is ready                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------- |
| Plugin runner, image worker | About 5 seconds when the new node has the image, 75 to 80 when it had to wait for the image registry      |
| PLC server and its database | 80 to 100 seconds, before the server waited for its database instead of restarting; the database takes 35 |
| RustFS                      | About 25 seconds                                                                                          |
| Tap, queue Valkey           | About 40 seconds                                                                                          |
| PDS                         | Not on a drained node, so not tried                                                                       |
| Postgres                    | About 4 seconds until another copy leads, and about 100 until there are three copies again                |

The image registry moves too, and for 25 to 50 seconds no node can pull from it. So the DaemonSet `images` keeps the
images of all our services on every node. `deploy.sh` does not wait for it: after a deployment, look before you drain a node.
`./cluster.sh kubectl -n unset rollout status daemonset/images` ends when every node has them.

### After a loss

- **No address moves.** A client whose node is gone must use another one.
- **With copies elsewhere:** web, the API, `handle-dns`, Traefik and Postgres. Web needs a ready API, and the API
  needs Postgres. When either is away, pages, sign-in and saves may fail although web answers.
- **One copy and no data:** the plugin runner, the image worker, SearXNG, Smokescreen, the cache
  Valkey, the PLC server and Mailpit. Kubernetes starts them elsewhere about five minutes after the node is lost.
- **One copy with a volume:** the PDS, Tap, RustFS, the queue Valkey, the PLC directory's database and the image registry.
  Longhorn has the data on the other nodes, but these **do not move by themselves**: Kubernetes cannot know that the lost
  node stopped writing. They return with the node, or after an operator who is sure that it is off
  [removes its pods](https://longhorn.io/docs/1.13.1/high-availability/node-failure/).

The copy of the API that reads the public records may be on the lost node. The other takes over once Postgres sees that
connection as gone.

While the PDS is away nobody can sign in. While the queue is away the site works, [with less](#recover).

**What is lost.** With one node: nothing that was written, as long as the other two are healthy. The cache Valkey and
Mailpit's mail live in memory and always start empty. With two nodes, the cluster itself stops. Every volume has the
reclaim policy `Delete`: removing a claim, the namespace or the CloudNativePG `Cluster` removes the data and all its
copies, the backup's volume among them. Copies are no backup, and [the one there is](#the-backup) is in this cluster too.

## Recover

| What you see                                                              | What to do                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy.sh` stops at `Job migrate failed`                                 | The API and web still run the earlier version, unless the script said that it stopped the API. `deploy.sh` prints the Job's last lines. Correct the migration, and build and deploy again.                                                                                                         |
| The migration reports `checksum_mismatch`                                 | A migration this cluster has applied was edited afterwards. Put its text back and make the change in a new migration. If the order of the branch's own migrations changed, [start a new database](#start-a-new-database).                                                                          |
| The API's health answer shows `queueAway: 1`                              | The queue Valkey does not answer. The API stays ready and serves pages. Picture uploads are refused, and so are new members' follows and friend requests; background jobs wait. Bring the queue back: the API connects again by itself, without a restart.                                         |
| The API is not ready, and the queue Valkey was just changed               | That Valkey is older than 9.2 and cannot count the limits. Deploy the version in `../../services/valkey/`.                                                                                                                                                                                         |
| Uploads are refused while the cache Valkey is away                        | Bring it back. Uploads work again within seconds, without a restart.                                                                                                                                                                                                                               |
| Pages do not follow what members change                                   | Check `tap-0` and [which copy of the API reads](#who-reads-the-public-records). After Tap returns, it may take a minute to connect again.                                                                                                                                                          |
| A pod stays at `ImagePullBackOff`                                         | Check `./cluster.sh kubectl -n unset-build get pods`. The pull is tried again once the registry runs. If the registry lost its images, run `./images.sh <commit> --again` and `./deploy.sh <commit>`, with the commit that is deployed.                                                            |
| Saving fails with `too many connections`                                  | The pools ask for more than the 112 connections the `backend` role may hold. `bun test scripts/staging-connection-budget.test.ts`, from the repository root, adds them up.                                                                                                                         |
| Saving a page answers `busy`                                              | Another change to that page was still running after five seconds, or an API copy was killed in the middle of one: its turn ends within 15 seconds. Nothing was saved; try again.                                                                                                                   |
| `plugin-runner`, `image-worker`, `searxng` or `pds-0` stays at `Init:0/1` | Its network rules are not in force. `./cluster.sh kubectl -n unset logs <pod> -c await-policy` says so. Check `./cluster.sh kubectl -n unset get networkpolicy` and K3s on that node; the pod starts by itself once the rules hold.                                                                |
| `deploy.sh` or `images.sh` says another one runs                          | Wait for it. If it was cut off, remove what it left, with the command it prints.                                                                                                                                                                                                                   |
| Search finds nothing, or says it is unavailable                           | Ask what the engines answered: `./cluster.sh kubectl -n unset logs deploy/searxng`. Engines refuse an address that asks often; that passes. If all fail with `proxy error`, check `deploy/smokescreen`. After a restart of SearXNG, links to pictures from before it no longer work; search again. |
| A secret is missing                                                       | Run `deploy.sh`. `secrets.sh` makes what is missing and never replaces what exists, so it does not rotate a secret.                                                                                                                                                                                |

### Narrow web's rights on an existing queue

`secrets.sh` never replaces a value, so a cluster made before web's user had a short list of commands keeps the wide
rights. Once, for such a cluster: copy `material`, delete `valkey-queue.conf` from it, run `./secrets.sh`, which writes the
file again with the same passwords, and restart the queue with
`./cluster.sh kubectl -n unset rollout restart statefulset/valkey-queue`. For a few seconds each copy of web counts alone,
and uploads and background jobs wait.

### Start a new database

While the refactor's migrations still move, a commit can no longer fit the database an earlier one made. The cluster can
then take an empty database and keep the old one beside it. **Only for made-up members:** it is not a clean start.

1. Create it with a `Database` of the CloudNativePG operator in `unset`: cluster `postgres`, owner `migrator`, template
   `template1`, both locales `en_US.utf8`, and `databaseReclaimPolicy: retain`. That setting keeps the database when the
   `Database` object is removed. It does not protect the volume.
2. Name it for this cluster: `./cluster.sh kubectl -n unset patch configmap ids --type=merge -p '{"data":{"PG_DATABASE":"<name>"}}'`.
3. Run `deploy.sh`. The migration fills it, takes every right from `PUBLIC` and lets each service's role connect. Then every
   service that opens Postgres restarts on it.
4. Check the rights. The list must name `migrator`, `backend`, `backend_auth`, `door` and `indexer`, and no entry may
   start with `=`, which is `PUBLIC`:

   ```sh
   ./cluster.sh kubectl -n unset exec postgres-1 -c postgres -- psql -XAtc "select datacl from pg_database where datname = '<name>'"
   ```

5. Approve the plugins again ([how](#approve-a-plugin-or-switch-it-off)): approvals are kept in the database. `smoke.ts` needs Hello.

The template takes advisory locks from every login that needs none, and large objects from all.

No key is added for a new database or a new sign-in: what the API seals, community grants included, is sealed with the
`seal_keyring` that `secrets.sh` made with the cluster. It has to stay, or nothing sealed before opens again.

**Once, for a cluster made before 2026-12-24, right before the first deployment with this in it.** Its manifest had no
`postInitTemplateSQL`, and the operator runs that only for a new cluster. This cluster has a known-abuse list, so the API
takes its members for real ones and does not start on a database left open: the deployment would stop at its new copies
with `database.schema_refused` and `rights_open`, while the earlier ones go on serving. The earlier release keeps every
lock it uses.

1. Find the primary: `./cluster.sh kubectl -n unset get cluster postgres -o jsonpath='{.status.currentPrimary}'`.
2. From a checkout of the commit to deploy, run the script on the database in use (`PG_DATABASE` in the ConfigMap `ids`,
   else `unset`), on `template1`, from which later ones are made, and on each older database you may go back to whose
   release has the migration `20261223011248_account_leaving`. An earlier release takes a shared lock as `backend`, which
   the script leaves to `migrator` alone, so it could no longer write notifications. Each answers `COMMIT`, and running
   it again changes nothing:

   ```sh
   for database in <the database in use> template1; do
     ./cluster.sh kubectl -n unset exec -i <the primary> -c postgres -- \
       psql -X -v ON_ERROR_STOP=1 -d "$database" < ../../services/postgres/close-public-rights.sql
   done
   ```

3. Run `deploy.sh`. Neither the API nor the indexer logs `database.rights_open`.

These keep what they had, and nothing brings them in line with the empty database:

- **The PDS and the PLC directory:** accounts and records stay. Their owners sign in as new members.
- **Tap:** it does not send again what the old database confirmed. The new one learns an earlier record only when it changes.
- **The queue Valkey:** jobs that wait there run against the new database.
- **RustFS:** plugin data stays.

So test with members made afterwards. Where earlier members matter, or people could be shown the wrong thing, use a new
cluster or namespace with fresh stores. Naming the old database again leads back to it, with a commit it fits, and with
the same gaps the other way round.

## Roll back

Run `./deploy.sh <earlier commit>`. It applies that commit's images, manifests and set-up scripts together. If its release is
no longer in `local/releases/`, build it first with `./images.sh <earlier commit>`. Migrations only go forward, so this works only when the earlier
version can use the newer database. `deploy.sh` keeps
the last migration that an earlier API cannot run on (`unset.sh/schema`) in the ConfigMap `ids`, as `SCHEMA.<database>`, and
refuses a commit without it before anything stops. The first is `20261223175205`: it takes the foreign key from `auth.session`
that an API from before it relies on to sign browsers out. From `20261224082000` on, a deletion that has begun says what it takes to
go on; an API from before it lets any fresh sign-in finish one. The number is kept just before the migration, so it stays when that
fails. To go back then, look first whether the database has it:
`SELECT name FROM drizzle.__drizzle_migrations WHERE name LIKE '<the number the refusal names>%'`. Only if there is no row, take the key out of
`ids` and deploy the earlier commit. The queue Valkey does not go back below 9.2.2: an older one cannot read its file, and
the API is not ready beside one that answers. Going back and forth between two commits with the same migrations has been tried here.
What a restore was tried with is under [the backup](#the-backup).

An approval does not go back with the commit: a plugin whose older version is in the older image stays off until that
version is approved again. A commit from before approvals does not ask for one, so `deploy.sh` gives it no plugins at all:
[going back to an earlier image with plugins](../../README.md#go-back-to-an-earlier-image-with-plugins).

A commit whose API does not know unconfirmed records needs the API and the indexer stopped and those rows deleted first:
[an API that does not know unconfirmed records](../../README.md#an-api-that-does-not-know-unconfirmed-records).

The Secrets are the exception: `deploy.sh` makes them with this checkout's `secrets.sh`, which gives the migration an empty
`pg_plugin_operator_password`. A commit without the migration `lock_rights` refuses an empty one, so `deploy.sh` stops at
its migration. To go back to one, check it out and run its own `deploy.sh`.

`deploy.sh` refuses a commit that still runs OpenFGA or a plugin worker, before it changes anything. A cluster that had a
worker keeps its user in `valkey-queue.conf` and its keys in `material`: delete `valkey-queue.conf`, `plugin-worker.crt`,
`plugin-worker.key`, `plugin_worker_signing_key`, `plugin_worker_public_key` and `valkey_queue_worker_password` there, run
`deploy.sh`, and restart `valkey-queue`.

## What OpenFGA left

Postgres decides every permission. A new cluster never had OpenFGA. One that did still has its database, with the DIDs of
members who have deleted their account since, and its keys. Drop the database and the role, then delete what only OpenFGA used:

```sh
./cluster.sh kubectl -n unset exec <the primary> -c postgres -- psql -c "DROP DATABASE openfga" -c "DROP ROLE openfga"
```

- from `material` in `unset-keys`: `openfga.crt`, `openfga.key`, `openfga-config.yaml`, `openfga_key`,
  `pg_openfga_password` and `outbound-cas.crt`;
- from `ids` in `unset`: `OPENFGA_STORE_ID`, `OPENFGA_MODEL_ID` and `OPENFGA_MODEL_COMMIT`.

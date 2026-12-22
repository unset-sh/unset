# K3s staging

A second staging for the refactor, on a three-node K3s cluster that only its own network can reach. It is being built
beside [today's staging](../staging/README.md), which still runs on Docker Compose through Coolify, and shares nothing
with it: it has its own PDS, PLC directory, certificate authority, secrets and synthetic members.

This page is for whoever deploys, checks or repairs it. The addresses and set-up of the machines are kept in the
private infrastructure repositories.

## What does not work yet

- **Left out:** chat, Synapse, the group host, Ozone and reports, search, the simulated testers, and mail to the outside.
- **No public address.** The names are in no public DNS, and the certificates come from the environment's own authority.
- **No backup outside the cluster.** Losing the cluster loses its data.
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
  api -->|permissions| fga[OpenFGA x2]
  fga -->|its own database| pg
  api -->|cache| cache[(Valkey: cache)]
  api -->|events| queue
  api -->|pictures| image[Image worker]
  api -->|plugin packages and data| store[(RustFS)]
  api -->|plugin runs| runner[Plugin runner]
  api -->|records and blobs| edge
```

The second shows what runs without a request, and how identity is resolved.

```mermaid
flowchart LR
  indexer[Indexer] -->|reads events| tap[Tap]
  indexer -->|writes projections| pg[(Postgres x3)]
  tap -->|reads repositories| pds[PDS]
  tap -->|account documents| plc[PLC directory]
  pds -->|registers accounts| edge[Traefik x3]
  edge -->|plc name, cluster only| plc
  plc --> plcdb[(PLC Postgres)]
  api[API x2] -->|account documents| plc
  grapher[Graph worker] -->|account documents| plc
  grapher -->|application data| pg
  grapher -->|permissions| fga[OpenFGA x2]
  events[Plugin worker] -->|takes events| queue[(Valkey: queue)]
  events -->|starts runs| api
  dns[Cluster DNS] -->|handle questions| names[handle-dns x2]
  names -->|looks up the handle| pds
  pds -->|mail| mail[Mailpit]
```

The diagrams leave out DNS lookups, the set-up Jobs, the graph worker's Valkey connections, and Tap's and the graph
worker's calls through Traefik.

What holds the arrows in place is `app/network.yaml` and `edge/network.yaml`: every pod starts with no connections
allowed, in or out, and each rule opens one path. For example, the plugin runner accepts connections from the API and can open none: a plugin asks for data on
the connection the API already opened. `network-test.sh` tries the API, Postgres, DNS, the internet and the ports of the
pod's own node from the running pod, and each must be refused. No pod of the app can reach the internet.

Kubernetes starts a new pod about 0.2 s before K3s applies its rules, and a connection opened in that gap stays open.
The plugin runner and the image worker, which handle what strangers wrote, therefore start with an init container
(`await-policy.ts`) that tries the node's kubelet and the Kubernetes API until both refuse. That takes about two seconds.
If the rules never arrive, the pod stays at `Init:0/1`.

These two also run as users that are nobody on the node. Like every container of the app, theirs have a read-only root,
no capabilities, the runtime's seccomp profile and no Kubernetes token. [The runner's isolation page](../../../apps/plugin-runner/docs/isolation.md)
asks for gVisor on separate nodes before it runs plugins that Unset did not write. No node here has gVisor, so only
Unset's own Hello plugin runs.

Four namespaces separate the parts: `unset` holds the app, `unset-edge` Traefik, `unset-build` the image builder and
registry, and `unset-keys` the generated key material, with no pods.

## Files

| File                    | What it is                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| `app/`, `edge/`         | The two namespaces: settings, network rules and routes over `../../services/*/kubernetes.yaml` |
| `hardening.yaml`        | What every pod runs under                                                                      |
| `cluster-dns.yaml`      | The environment's names, for the cluster's own pods                                            |
| `builder/`, `images.sh` | Builds the images of a commit inside the cluster and serves them there                         |
| `secrets.sh`            | Makes the missing secrets, straight into Kubernetes                                            |
| `deploy.sh`             | Applies everything in dependency order; the migration finishes before the API starts           |
| `network-test.sh`       | Shows from the running pods which paths are open and which are refused                         |
| `local/`                | Not in Git: image digests and the rendered manifests                                           |

## Deploy

The cluster needs K3s with its network policies on, a default storage class, the CloudNativePG operator, and port 443 of
the nodes open to the network. You need `kubectl`, `jq`, `openssl`, `bun` and the cluster's kubeconfig. From this folder:

```sh
export KUBECONFIG=<the cluster's kubeconfig>
./images.sh          # builds HEAD, or the commit given; never uncommitted changes
./deploy.sh          # safe to run again
```

The images are built in the cluster and stay in its own registry. `deploy.sh` waits for each step: data services,
OpenFGA, the identity services and Traefik, the database migration, then the API and the rest. It ends with
`Deployed <commit>`. When a commit changes the lexicons, it also publishes them to this environment's PDS and restarts the
PDS, because sign-in reads the permissions there.

## Check it

```sh
./network-test.sh
(cd ../../../apps/web && NODE_IP=<a node> bun e2e/k3s-staging/smoke.ts)
```

`network-test.sh` prints `ok` or `WRONG` for each path. `smoke.ts` signs up a new member on the PDS, confirms the mailed
code, makes a profile with a picture, opens it signed out, signs in again, uses a plugin, and writes a record straight to
the PDS until it shows on the page. It leaves that member behind. Set `BROWSER` to a Chromium when Playwright has none.
Many runs close together meet the app's own sign-in limit, and more than two pictures at once are told to try again.

## Open it

None of the names is in public DNS. Point `k3s.unset.sh`, `k3s.unset.ac` and the handles `*.k3s.unset.name` at any node
on the client, and give it the environment's CA:

```sh
kubectl -n unset get configmap public-keys -o jsonpath='{.data.edge-ca\.crt}' > local/edge-ca.crt
curl --cacert local/edge-ca.crt --resolve k3s.unset.sh:443:<a node> https://k3s.unset.sh/health
```

The PDS wants an invite code, which `smoke.ts` shows how to make. Its mail stops in Mailpit:
`kubectl -n unset port-forward deploy/mailpit 8025`.

## Differences from Compose

- **The PDS's SSRF guard is off** (`app/pds.env`). It refuses private addresses, and here every name has one. The PDS's
  network rule lets it open connections to the edge and Mailpit only. With a public address, remove the setting.
- **Handles are verified by DNS** that `../../services/atproto/handle-dns.ts` answers from the PDS, because the API's
  egress guard refuses the private address an HTTPS check would reach. The guard itself is unchanged.
- **`PICTURE_CHECK=skip`**: no Ozone runs, and every account is a test account.
- **The visitor's address** is the connection's, as Traefik sees it; nothing sits in front. The limit on password tries
  at the PDS counts by it, as on staging.
- **Two copies of web and of the API.** Each edge pod keeps to one copy of web, whose session answers live ten seconds in
  its own memory. The API's copies and the graph worker can open 81 of the 84 connections the `backend` role may hold.
- **Between nodes** the pod network is not encrypted. Postgres, Valkey, OpenFGA, the API and the image worker use TLS
  themselves; the edge to web and the PDS, the API to the plugin runner and RustFS, and Tap's connections do not.

## When a node stops

Web, the API, OpenFGA, `handle-dns`, Postgres and Traefik have copies on other nodes. No address is shared between the nodes, so a
client moves to another node itself. These have one copy and are away until Kubernetes starts them elsewhere: the PDS, Tap, the indexer, the graph worker, the plugin worker and runner, the image worker, RustFS, both Valkeys, the PLC
directory with its database, Mailpit and the image registry.

A node that never ran a service pulls its image from the registry. When the registry is moving too, that takes minutes.
A Postgres copy waits for its node to return, because no two share one.

## Recover

| What you see                                           | What to do                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy.sh` stops at `Job migrate failed`              | The API and web still run the earlier version. `deploy.sh` prints the Job's last lines. Correct the migration, and build and deploy again.                                                                                                                                       |
| The migration reports `checksum_mismatch`              | A migration this cluster has applied was edited afterwards. Put its text back and make the change in a new migration. If the order of the branch's own migrations changed, [start a new database](#start-a-new-database).                                                        |
| The API is unready while the queue Valkey is away      | Bring the queue back; the API connects again by itself, without a restart. Until then members can read, write and sign in, but follows, friend requests and uploads are refused. Web keeps using the connections it has: an unready API gets no new ones, so do not restart web. |
| Uploads are refused while the cache Valkey is away     | Bring it back. Uploads work again within seconds, without a restart.                                                                                                                                                                                                             |
| Pages do not follow what members change                | Check `tap-0` and the indexer. After Tap returns, the indexer may take a minute to connect again.                                                                                                                                                                                |
| A pod stays at `ImagePullBackOff`                      | Check `kubectl -n unset-build get pods`. The pull is tried again once the registry runs. If the registry lost its images, run `images.sh` and `deploy.sh`.                                                                                                                       |
| Saving fails with `too many connections`               | The pools ask for more than the 84 connections the `backend` role may hold. `bun test scripts/k3s-staging.test.ts`, from the repository root, adds them up.                                                                                                                      |
| Saving fails after ten seconds, `LockError` in the log | More than eight members change their pages at once. Each API copy has four connections for that (`page-lock` in `libs/postgres/create.ts`) and holds one for the whole change. Nothing was saved; try again. Adding connections needs a higher limit on the `backend` role.      |
| `plugin-runner` or `image-worker` stays at `Init:0/1`  | Its network rules are not in force. `kubectl -n unset logs <pod> -c await-policy` says so. Check `kubectl -n unset get networkpolicy` and K3s on that node; the pod starts by itself once the rules hold.                                                                        |
| A secret is missing                                    | Run `deploy.sh`. `secrets.sh` makes what is missing and never replaces what exists, so it does not rotate a secret.                                                                                                                                                              |

### Start a new database

While the refactor's migrations still move, a commit can no longer fit the database an earlier one made. The members are
synthetic, so the cluster can take an empty database and keep the old one beside it. Accounts on the PDS stay, and their
owners sign in as new members.

1. Create it with a `Database` of the CloudNativePG operator in `unset`: cluster `postgres`, owner `migrator`, template
   `template0`, both locales `en_US.utf8`, and `databaseReclaimPolicy: retain`.
2. Name it for this cluster: `kubectl -n unset patch configmap ids --type=merge -p '{"data":{"PG_DATABASE":"<name>"}}'`.
3. Run `deploy.sh`. The migration fills it, and every service that opens Postgres restarts on it.

Naming the old database again leads back to it, with a commit it fits. OpenFGA keeps its own database throughout.

## Roll back

Run `./images.sh <earlier commit>` and `./deploy.sh`. Migrations only go forward, so this works only when the earlier
version can use the newer database. The queue Valkey does not go back below 9.2.2: an older one cannot read its file, and
the API is not ready beside one. Neither a rollback nor a restore has been rehearsed here.

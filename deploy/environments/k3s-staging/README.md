# K3s staging

Unset on a three-node K3s cluster, open to its LAN only, with synthetic members. Chat, Synapse, the group host, Ozone,
search and mail to the outside are left out. It shares nothing with [staging](../staging/README.md): its own PDS, PLC
directory, certificate authority and secrets.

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
the nodes open to the LAN. `KUBECONFIG` defaults to `~/.kube/unset-staging.yaml`. Needs `kubectl`, `jq`, `openssl` and
`bun`.

```sh
./images.sh          # the images of HEAD, or of the commit given
./deploy.sh          # safe to run again
./network-test.sh
(cd ../../../apps/web && NODE_IP=<a node> bun e2e/k3s-staging/smoke.ts)
```

To go back, run `images.sh` and `deploy.sh` with the earlier commit; migrations only go forward.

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
- **The visitor's address** is the connection's, as Traefik sees it; nothing sits in front.
- **Two copies of web, one of the API.** Each edge pod keeps to one copy of web, whose session answers live ten seconds
  in its own memory. The API's pools fill the 40 connections the `backend` role may hold (`app/api.env`), so a second
  copy needs a higher limit first.
- **Between nodes** the pod network is not encrypted. Postgres, Valkey, OpenFGA, the API and the image worker use TLS
  themselves; the edge to web and the PDS, the API to the plugin runner and RustFS, and Tap's connections do not.

## What stops when a node does

Web, OpenFGA, `handle-dns`, Postgres and Traefik keep answering from the other nodes; there is no shared
address, so a client moves to another node itself. One copy each, down until rescheduled: the API, the PDS, Tap, the indexer, the
graph worker, the plugin worker and runner, the image worker, RustFS, both Valkeys, the PLC directory with its database,
Mailpit and the image registry. A node that never ran one of them pulls its image from the registry, which may be moving
too: in one drain two pods waited three minutes for that.

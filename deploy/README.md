# deploy

How the Unset stack is put up (agent-kit org-0023). This folder started clean on 2026-11-25. Nothing in it comes
from `unset-sh/deployment`.

| Folder                | What it holds                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/<name>/`    | One service: its `compose.yaml` and the settings that are the same everywhere. Docker and Podman both run it.                                                                 |
| `environments/<env>/` | Where the stack runs (`local` and `staging`, later `production`): which services, which image digests, that environment's values and secret file paths. Never a secret value. |

A service is grouped by what it is, never by runtime: there is no `docker/` and `podman/` copy. A runtime-specific
file (a Podman systemd unit, if we adopt them) sits beside the service's compose file.

The root `compose.yaml` is not an environment. It holds only the services `bun test` needs.

For the Linux homelab VM behind Pangolin, follow [Run staging](environments/staging/README.md). It includes
Traefik with Let's Encrypt/deSEC DNS-01, internal TLS, first-boot database/model setup and the upstream
certificate-verification prerequisite, and the four simulated testers (`services/personas`, `apps/personas`). Staging
configuration requires Alex's review and owner-supplied secrets.

## Run the local environment

Docker Compose 2.20 or later reads `include` (https://docs.docker.com/compose/how-tos/multiple-compose-files/include/).
Podman's support for `include` is unverified.

1. Create the secret files the environment names. They stay on this machine; `secrets/` is ignored and nothing is
   printed. It creates only the files that are missing, so run it again after pulling a change that adds a service:

   ```sh
   deploy/environments/local/new-secrets.sh
   ```

2. Start it:

   ```sh
   docker compose -f deploy/environments/local/compose.yaml up -d
   ```

OpenFGA then answers on `127.0.0.1:8080` with the key in `deploy/environments/local/secrets/openfga-key`.
Valkey answers on `127.0.0.1:6379` with the password in `deploy/environments/local/secrets/valkey-password`;
web run on this machine reaches it with `VALKEY_URL=redis://127.0.0.1:6379`, `VALKEY_PASSWORD_FILE` and
`RATE_LIMIT_KEY_FILE` pointing at `secrets/valkey-password` and `secrets/rate-limit-key`.
RustFS 1.0.7 answers S3 on `http://127.0.0.1:9000` (region `us-east-1`, bucket `unset`). `new-secrets.sh` writes a
new access key and secret to `deploy/environments/local/secrets/rustfs-access-key` and `rustfs-secret-key` before
the port is published; those are the only credentials this stack uses. TLS is off on that loopback port. The
console (9001), WebDAV, FTP, FTPS and SFTP stay off, and RustFS does not check for updates at startup. The first
start creates the `unset` bucket and keeps objects in the `rustfs-data` volume. `curl --fail
http://127.0.0.1:9000/health` checks the API; the compose healthcheck also checks that the bucket exists.
A PDS with AT Protocol permissioned spaces (`@atproto/pds` 0.6.0) and its own PLC directory answer over HTTPS as
`https://pds.local.unset.sh` and `https://plc.local.unset.sh`, names that resolve only inside the stack. On this
machine they are on `127.0.0.1:8444`, with a certificate from the local CA in `secrets/pds-ca.crt`:
`curl --cacert deploy/environments/local/secrets/pds-ca.crt --resolve pds.local.unset.sh:8444:127.0.0.1
https://pds.local.unset.sh:8444/xrpc/_health`. The admin password is in `secrets/pds-admin-password`. An API that
uses them joins the `pds` network and runs with `UNSET_ENV=dev`, `PLC_URL=https://plc.local.unset.sh/`,
`INTERNAL_HOSTS` set to those names and the handle names in `deploy/services/pds/compose.yaml`, and
`NODE_EXTRA_CA_CERTS` pointing at the CA.

The testers' stack (`unset-local-*`: the API, web and the indexer, web on `http://localhost:3000`) is not part of this compose
project. `deploy/environments/local/swap-app.sh [--migrate]` rebuilds its API and web from the committed HEAD and
swaps them in, keeping each old container stopped as `<name>-before-<tag>`; Postgres, Tap and the indexer keep
running. It mounts the secret files from `~/.unset/local` read-only and never reads them, and joins the API to
`local_search` with `SEARXNG_URL=http://searxng:8080`, so web search reaches this project's SearXNG. When this
project's Mailpit is up (network `unset-local_mail`), it also sends the API's confirmation codes there; read them at
`http://127.0.0.1:8025`.

## Run the real-PDS check

From the repository root, `bun run check` runs the standard product checks and unit/integration tests using
the disposable services in the root `compose.yaml`. That stack does not include a PDS. The separate
[`check:pds` scenario](environments/chatbrowser/space-copy.check.ts) verifies key-copy storage, replacement
and removal in a member's private space against a real PDS, and [`spaces.check.ts`](../apps/api/src/adapters/atproto/spaces.check.ts)
verifies the space behaviour Unset relies on ([docs/protocol/spaces.md](../docs/protocol/spaces.md)); a passing root check
does not verify either.

Run it after owner-authorized setup of the [chat browser environment](environments/chatbrowser/compose.yaml),
including its PDS/PLC services, TLS proxy, lexicon bootstrap and an API image built from the current checkout.
The `pds-setup` service supplies the existing PDS admin credential and trusted CA on the environment's `pds`
network. The scenario creates a test account there. From `deploy/environments/chatbrowser`:

```sh
UNSET_COMMIT="$(git rev-parse HEAD)" docker compose run --rm -T --entrypoint bun \
  -v "$PWD/space-copy.check.ts:/app/deploy/environments/chatbrowser/space-copy.check.ts:ro" \
  -w /app pds-setup test ./deploy/environments/chatbrowser/space-copy.check.ts
UNSET_COMMIT="$(git rev-parse HEAD)" docker compose run --rm -T --entrypoint bun \
  -w /app pds-setup test ./apps/api/src/adapters/atproto/spaces.check.ts
```

This invokes the same test command as the root `check:pds` script directly inside the API image.
Use the native test runner here: Bun 1.4.5 package-script execution reports `MissingShell` in the distroless
image, including with `--shell=bun`.
The check fails if its required environment is unavailable. It does not provision that environment or skip its
assertions. Record its result separately from the root checks.

`.github/workflows/full-stack.yml` puts up this environment with `up.sh`, runs web's Playwright suites (`bun run e2e`)
and both commands above on every push to `staging` and nightly at 04:41 UTC, and keeps the results for 7 days when it
fails. It does not run on pull requests (decision 8).

## Production gate

Every production deploy starts with
[`require-full-stack-green.sh`](../.github/scripts/require-full-stack-green.sh) on the commit being deployed:

```sh
.github/scripts/require-full-stack-green.sh "$(git rev-parse HEAD)"
```

It passes only when the newest [`full-stack.yml`](../.github/workflows/full-stack.yml) run on `staging` for that
exact commit finished green. No run, a run still going, or a red or cancelled newest run stops the deploy, and there
is no override: fix the failure on staging and let the suite pass again. Staging deploys do not use it.

## Run web on this machine

Web binds to `127.0.0.1` by default. For local server development, build web and use its direct loopback URL:

```sh
UNSET_ENV=dev PUBLIC_ORIGIN=http://localhost:3000 HTTP_ALLOWED_HOSTS=localhost,127.0.0.1 LISTEN_PORT=3000 \
TRUSTED_PROXY_MODE=socket \
bun apps/web/server.ts   # plus web's other settings (apps/web/docs/site/running.md)
```

Set the API's `WEB_ORIGIN` to the same `http://localhost:3000`. Use `localhost`, not `127.0.0.1`: a passkey's relying
party must be a domain, and browsers refuse an IP address. In dev the API's OAuth client is atproto's loopback client,
whose callback may not name `localhost`, so the API registers `http://127.0.0.1:3000/auth/callback` and web sends any
request on `127.0.0.1` on to the same path on `localhost` (`apps/api/src/config.ts` `oauthRedirectUri`, web's
`loopbackAlias`). An HTTPS origin needs a signing keyset and a public client metadata address. This HTTP setup is
for development only. Web keeps its `Secure`, `__Host-` cookies: sign-in and cookie-backed settings depend on the
browser allowing secure cookies on HTTP loopback, which is not portable across browsers. Do not remove those
cookie protections to make a browser accept this setup.

`socket` mode ignores `X-Forwarded-For` and every other forwarded address header. It retains site-wide and
per-member limits, and has no per-client IP limit. Sign-in is limited per browser by a cookie the server
mints and checks, with the shared sign-in ceiling as a backstop. It is also required for the optional host
proxy example below:
Docker Desktop can relay connections from unrelated containers as loopback, so trusting `127.0.0.1` would trust
those containers' forwarded claims too. A broad private-network CIDR is not a proxy identity either.

Inside the web image, `LISTEN_HOST=0.0.0.0` explicitly accepts connections on the container interface. Restrict
published ports to loopback for local use and put the container on a trusted private network behind its edge.
Use `header` mode only where network controls ensure that the configured proxy addresses belong exclusively to
the trusted edge, which replaces incoming forwarded headers. The host-proxy example does not provide that boundary.

## Optional Docker Desktop TLS example

Traefik remains in the local stack (`services/traefik/`), with its HTTPS port published on loopback. It reads routes
from the environment's files, never the container runtime's socket, runs as an unprivileged user with a read-only
filesystem, and keeps no access log. **No web route is enabled by default.**

`environments/local/traefik/web.yaml.example` preserves the former route to `host.docker.internal:3000`. Traefik
3.7.20's [directory provider](https://github.com/traefik/traefik/blob/v3.7.20/pkg/provider/file/file.go#L516-L522)
ignores its `.example` extension. This is an optional Docker Desktop proxy experiment, not a supported portable
local setup: on Linux, `host-gateway` reaches the host's bridge address, not its loopback-only listener. Do not
widen the host listener to make that route work.

To opt into the example on Docker Desktop, copy it to `web.yaml` in the same directory and run web with
`PUBLIC_ORIGIN=https://unset.localhost:8443`, `HTTP_ALLOWED_HOSTS=unset.localhost` and
`TRUSTED_PROXY_MODE=socket`. Keep the default `LISTEN_HOST=127.0.0.1`. Verify reachability on that Docker Desktop
installation; this route has not been verified here. Traefik uses a self-signed certificate. The route cannot
identify each client's IP, and the API's current OAuth origin restriction means it is not a complete sign-in setup.
Remove the copied `web.yaml` to disable the experiment again.

## Adopting Podman, Quadlet, Ansible or OpenTofu

None of these is implemented here yet. Before adopting one:

- Podman adoption needs verification of rootless users/UIDs, volume permissions, networks, secrets and `include`. Quadlet/systemd additionally needs target-host startup/restart/reboot behavior; Compose validation proves none of these.
- Ansible changes require scoped inventory, pinned collections, idempotent tasks and recovery; check/diff can reveal secrets and cannot prove safe execution. OpenTofu work uses `tofu`, reviewed providers and a plan; state/saved plans may contain secrets and do not authorize apply.

## Plugin store

`deploy/services/plugin-store/publish.ts` publishes one plugin package into the package store (RustFS bucket
`plugin-packages`). The package is the manifest and the two files it names, `backend` (one bundled ES module) and `ui`;
nothing else in the folder is published. With `--print` it only prints the id, so the id can be read from a checkout.
Staging runs it as the plugin image's one-shot service (`compose.yaml`), with that image's `/plugin` as the folder and
the publisher key (`PLUGIN_STORE_ACCESS_KEY_FILE`, `PLUGIN_STORE_SECRET_KEY_FILE`), whose policy is put and get on this
bucket only. Nothing here is trusted: the API reads a file only when its bytes hash to the name it asked by, so a wrong
upload can fail a package but never change one.

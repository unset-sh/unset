# deploy

How the Unset stack is put up (agent-kit org-0023). This folder started clean on 2026-11-25. Nothing in it comes
from `unset-sh/deployment`.

| Folder                | What it holds                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/<name>/`    | One service: its `compose.yaml` and the settings that are the same everywhere. Docker and Podman both run it.                                                                 |
| `environments/<env>/` | Where the stack runs (`local`, later `staging` and `production`): which services, which image digests, that environment's values and secret file paths. Never a secret value. |

A service is grouped by what it is, never by runtime: there is no `docker/` and `podman/` copy. A runtime-specific
file (a Podman systemd unit, if we adopt them) sits beside the service's compose file.

The root `compose.yaml` is not an environment. It holds only the services `bun test` needs.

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
Garage answers S3 on `http://127.0.0.1:3900` (region `garage`, bucket `unset`), with the access key in
`deploy/environments/local/secrets/garage.env`. It sets itself up on its first start and keeps its data in the
`garage-data` volume. It has no admin API; `docker compose -f deploy/environments/local/compose.yaml exec garage
/garage status` shows the node.

## Web behind Traefik

Traefik is the edge (`services/traefik/`): it ends HTTPS and adds the visitor's address to `X-Forwarded-For`,
replacing any the visitor sent. It reads routes from the environment's files (`environments/local/traefik/`), never
from the container runtime's socket, runs as an unprivileged user with a read-only filesystem, and keeps no access
log.

Locally it answers on `https://unset.localhost:8443` with its own self-signed certificate (the browser warns once)
and forwards to web on this machine, port 3000, until web joins the stack. Web binds `127.0.0.1` only
(`apps/web/server.ts`). Traefik's local route uses `host.docker.internal` (`environments/local/traefik/web.yaml`).
On Docker Desktop that connection arrives as `127.0.0.1`, so web trusts loopback and no wider range. Checked on
Docker Desktop 29.6.1 for macOS: a container request to `host.docker.internal` reached a process bound to
`127.0.0.1`, and the process saw the peer as `127.0.0.1`. A Linux host-gateway address is the bridge, which does
not reach a loopback listener; this page describes the Docker Desktop path that was checked.

```sh
PUBLIC_ORIGIN=https://unset.localhost:8443 HTTP_ALLOWED_HOSTS=unset.localhost LISTEN_PORT=3000 \
TRUSTED_PROXY_MODE=header TRUSTED_PROXY_HEADER=x-forwarded-for \
TRUSTED_PROXY_CIDRS=127.0.0.1/32,::1/128 \
bun apps/web/server.ts   # plus web's other settings (apps/web/docs/site/running.md)
```

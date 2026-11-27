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
RustFS 1.0.7 answers S3 on `http://127.0.0.1:9000` (region `us-east-1`, bucket `unset`). `new-secrets.sh` writes a
new access key and secret to `deploy/environments/local/secrets/rustfs-access-key` and `rustfs-secret-key` before
the port is published; those are the only credentials this stack uses. TLS is off on that loopback port. The
console (9001), WebDAV, FTP, FTPS and SFTP stay off, and RustFS does not check for updates at startup. The first
start creates the `unset` bucket and keeps objects in the `rustfs-data` volume. `curl --fail
http://127.0.0.1:9000/health` checks the API; the compose healthcheck also checks that the bucket exists.

## Web behind Traefik

Traefik is the edge (`services/traefik/`): it ends HTTPS and adds the visitor's address to `X-Forwarded-For`,
replacing any the visitor sent. It reads routes from the environment's files (`environments/local/traefik/`), never
from the container runtime's socket, runs as an unprivileged user with a read-only filesystem, and keeps no access
log.

Locally it answers on `https://unset.localhost:8443` with its own self-signed certificate (the browser warns once)
and forwards to web on this machine, port 3000, until web joins the stack. Start web with these settings so it
trusts Traefik's address on Docker's networks and no other:

```sh
PUBLIC_ORIGIN=https://unset.localhost:8443 HTTP_ALLOWED_HOSTS=unset.localhost LISTEN_PORT=3000 \
TRUSTED_PROXY_MODE=header TRUSTED_PROXY_HEADER=x-forwarded-for TRUSTED_PROXY_CIDRS=172.16.0.0/12 \
bun apps/web/server.ts   # plus web's other settings (apps/web/docs/site/running.md)
```

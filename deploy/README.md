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

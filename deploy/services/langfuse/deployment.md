# Private homelab deployment

Deployed and verified on November 27, 2026. Langfuse 4.83.0 is healthy on a new
isolated VM; no existing product service was changed.

| Item                         | Actual value                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------- |
| Proxmox                      | `pve-02`, `10.10.0.20`, Proxmox 9.2.20                                          |
| VM                           | `641`, `unset-langfuse`, 4 vCPUs, 16 GiB RAM, 128 GiB `local-lvm` disk          |
| Guest                        | Ubuntu 24.04.5 amd64, cloud-image release `20261017`                            |
| Network                      | `vmbr0`, untagged DHCP, MAC `BC:24:11:26:8C:00`, current IP `10.10.0.248`       |
| SSH                          | `alex`, existing owner SSH identity, strict verified host key                   |
| Guest ED25519 fingerprint    | `SHA256:sooKYtYw12YboMFO3BCIVrnv5fFIVeXn0qgnzYuhwzA`                            |
| VM policy                    | `protection=1`, `onboot=0`; it will not start automatically after a host reboot |
| Service directory            | `/opt/langfuse`                                                                 |
| Compose project              | `unset-langfuse-homelab`                                                        |
| Docker network               | `unset-langfuse-homelab_langfuse-data`, internal-only                           |
| VM published container ports | **None**                                                                        |
| Owner                        | `langfuse@mx.v2e.sh`; login verified, test session signed out                   |
| Owner credential record      | VM-only `/srv/langfuse-private/owner-login.json`, root `0600`                   |
| Project credential record    | VM-only `/srv/langfuse-private/project-mcp-credentials.json`, root `0600`       |
| Project                      | `unset-homelab`                                                                 |

Credentials were generated only inside this new VM with Alex's explicit
permission. The enclosing secret directory is root-owned `0700`. No credential
values were printed, committed or copied to local files. All one-time
`LANGFUSE_INIT_USER_*` values were removed from `web.env` and the recreated web
container after verifying sign-in. The protected owner record remains available
to Alex through his SSH access. Do not print it into agent context or logs.

## Access from the laptop

The verified private tunnels currently provide:

- Web: <http://127.0.0.1:13000>
- Media S3 origin: `http://127.0.0.1:19090`

Both listeners bind only to laptop `127.0.0.1`. There is no VM host listener,
public DNS route, Pangolin route or public TLS certificate. The MCP adapter uses
its own private Unix-domain SSH tunnel and does not depend on these browser
listeners; see [agent tool setup](../../../.agents/tools/README.md).

The current browser tunnel control socket is
`/tmp/unset-tool-setup-20261127/langfuse-browser-ssh.sock`. It is temporary and
ends if the laptop or SSH process stops. Stop that tunnel deliberately with:

```sh
ssh -S /tmp/unset-tool-setup-20261127/langfuse-browser-ssh.sock -O exit alex@10.10.0.248
```

For a new tunnel, start from the product repository root. Resolve current
container IPs through the verified SSH connection; do not assume the recorded
`172.18.0.6` web / `172.18.0.5` MinIO addresses survive container recreation.
Run these Bash commands in a terminal and keep the final SSH process open:

```bash
LF_SSH=(ssh -i "$HOME/.ssh/id_ed25519" -o BatchMode=yes \
  -o StrictHostKeyChecking=yes \
  -o "UserKnownHostsFile=$PWD/.agents/tools/langfuse/known_hosts" \
  -o GlobalKnownHostsFile=/dev/null -o HostKeyAlias=unset-langfuse-641)
LF_WEB_IP=$("${LF_SSH[@]}" alex@10.10.0.248 \
  'sudo -n env DOCKER_CONFIG=/run/langfuse-docker-config docker --host unix:///var/run/docker.sock inspect --format "{{(index .NetworkSettings.Networks \"unset-langfuse-homelab_langfuse-data\").IPAddress}}" unset-langfuse-homelab-langfuse-web-1')
LF_S3_IP=$("${LF_SSH[@]}" alex@10.10.0.248 \
  'sudo -n env DOCKER_CONFIG=/run/langfuse-docker-config docker --host unix:///var/run/docker.sock inspect --format "{{(index .NetworkSettings.Networks \"unset-langfuse-homelab_langfuse-data\").IPAddress}}" unset-langfuse-homelab-langfuse-minio-1')
[[ "$LF_WEB_IP" =~ ^172\.18\.[0-9]+\.[0-9]+$ ]] || exit 1
[[ "$LF_S3_IP" =~ ^172\.18\.[0-9]+\.[0-9]+$ ]] || exit 1
"${LF_SSH[@]}" -N -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
  -L "127.0.0.1:13000:$LF_WEB_IP:3000" \
  -L "127.0.0.1:19090:$LF_S3_IP:9000" alex@10.10.0.248
```

The checks intentionally stop if the Docker subnet changes; inspect the new
network before adjusting them. If DHCP changes the guest address, identify VM
641 through the trusted Proxmox guest agent and retain host-key verification.
Do not kill an unrelated process when a local tunnel port is occupied.

## Checks and operating limits

The Ubuntu GPG checksum signature and exact image SHA256 passed before import.
Docker repository authentication and all four pinned package hashes passed.
Installed Engine/CLI is 29.10.0, containerd 2.4.2 and Compose 5.8.0.
`qemu-guest-agent` is active and Proxmox agent ping passed. All images were
pulled using a fixed local Docker Unix socket and an empty Docker configuration,
without ambient registry authentication.

Verified against the running amd64 stack:

- PostgreSQL, ClickHouse, Redis, MinIO, web and worker are healthy; storage init
  exited successfully. First-volume setup and migrations completed.
- Health returns HTTP 200 / version 4.83.0; project authentication returns the
  expected single project. Owner CSRF/credentials/session sign-in passed.
- A synthetic OTLP span was accepted and read through the v2 observations API.
  Presigned media upload and download returned identical bytes.
- The synthetic trace was deleted; its observations disappeared and the media
  metadata API returned 404. No product traces or provider calls were used.
- Laptop web, sign-in and MinIO readiness requests through SSH returned 200.
- No host ports are published; signup, telemetry, code execution, in-app agent
  and gateway remain disabled. The internal network provides no external egress.

The first bootstrap exceeded its original 128 MiB memory limit; it completed
with 512 MiB, now retained in Compose. Explicit `HOSTNAME=0.0.0.0` makes application
listeners and their loopback healthchecks agree. Worker startup waits for web
health so the new PostgreSQL migrations finish first.

Use an empty config and the fixed socket for operator checks on the VM:

```sh
sudo env DOCKER_CONFIG=/run/langfuse-docker-config \
  docker --host unix:///var/run/docker.sock compose \
  --env-file /srv/langfuse-private/settings.env \
  -f /opt/langfuse/compose.yaml ps --all
```

Do not render expanded real Compose configuration or container environments.
`config --quiet` validates without displaying secret values. Do not remove
volumes to recover an unhealthy service.

Remaining maintenance work:

- No backup/restore drill or retention policy is configured. Keep valuable
  traces out until recovery and retention are established.
- The reviewed October OS baseline showed 78 available package upgrades; a
  scoped patch-maintenance pass remains outstanding. Package pins are recorded,
  not a promise that these versions stay current.
- Image publisher signatures/attestations and vulnerability scans have not run.
- Proxmox thin virtual disk allocations exceed physical pool capacity: about
  1.02 TiB virtual against an approximately 848 GiB pool, with about 657 GiB
  actually free at creation. Thinpool autoextend protection was not configured.
  Capacity monitoring and remediation require host-owner review.
- Automatic VM boot remains off; no public route or high-availability setup is
  configured. Upgrades and image rollback do not reverse database migrations.

Exact sources and checks: [sources.json](sources.json),
[vm-sources.json](vm-sources.json), [validation.json](validation.json).

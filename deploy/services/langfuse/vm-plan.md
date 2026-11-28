# New Langfuse VM on pve-02

This procedure was executed with Alex's authorization on November 27, 2026.
[Deployment status](deployment.md) records the resulting VM and checks. Keep
these commands as a reproducible procedure for a separately reviewed new target;
**do not rerun VM creation on the existing VM 641**. No existing guest, product
PostgreSQL or RustFS instance was changed.

## Selected target

| Setting            | Selected value                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| Proxmox node       | `pve-02`, existing strict SSH route `root@10.10.0.20`                                            |
| VM ID/name         | `641` / `unset-langfuse`                                                                         |
| Compute            | 1 socket, 4 vCPUs, 16 GiB RAM, ballooning disabled                                               |
| Disk               | **128 GiB**, allowing the application preflight's 100 GiB free-space floor after OS overhead     |
| Guest              | Official Ubuntu 24.04 LTS amd64 cloud image, release `20261017`                                  |
| Network            | VirtIO on untagged `vmbr0`, DHCP on existing `10.10.0.0/24` management LAN                       |
| Gateway            | Supplied by existing DHCP; documented router is CRS310 `10.10.0.1`                               |
| Login              | `alex`, existing owner-approved SSH **public** key; no guest password                            |
| Service paths      | Reviewed service files `/opt/langfuse`; separate owner-provisioned state `/srv/langfuse-private` |
| Application access | No VM host ports; laptop-only SSH tunnels web `13000` and S3 `19090` to current container IPs    |

The supplied inventory is 125 GiB physical RAM, 56 GiB already configured across
guests including stopped ones, and 16 cores/24 threads. Adding this VM brings
configured guest RAM to 72 GiB, leaving about 53 GiB before host/cache overhead.
This arithmetic is not a live capacity reservation. Recheck memory, cluster
quorum, storage free space, bridge availability and VM ID immediately before
creation. Select an **images-capable storage on pve-02** with space for this disk
and operating headroom. The actual deployment selected `local-lvm`; retain the
live check for future deployments. See the recorded thinpool allocation warning.

VM 641 was free at the live create check and was successfully created. An advisory inventory check alone cannot
reserve it: the final `qm create` is the authority. Proxmox checks VM-ID reuse and
reserves/locks the configuration during creation. Do not use `--force`,
`--skiplock` or an overwrite/restore option. Stop on any create failure.

## Verify the OS before importing it

The immutable release URL, image SHA256, Ubuntu signing fingerprint, Docker
package pins and sources are in [vm-sources.json](vm-sources.json). The image is
41 days old at preparation, satisfying the seven-day wait.

[verify-os-image.sh](verify-os-image.sh) requires `curl`, GnuPG and `sha256sum`.
It downloads only public files into a **new** directory, uses a separate GnuPG
home, checks the canonical signing-key fingerprint, verifies `SHA256SUMS.gpg`,
requires the reviewed checksum and verifies the downloaded image. Run it on an
approved verification host, or on pve-02 only once host file creation/downloads
are approved:

```sh
sh verify-os-image.sh /var/lib/vz/template/iso/langfuse-ubuntu-20261017
```

If any signature/checksum check fails, stop. Do not import the image or replace
the pin with whatever was downloaded. The signature and image SHA256 were
verified successfully on pve-02 using its existing GnuPG before import. The
script remains the mandatory pre-import gate for any future creation.
Do not install guest Docker packages or tooling on the Proxmox host.

## Create the VM after approval

Use the existing SSH identity with strict host verification. Do not copy its
private key into Proxmox or the VM. Place only the already approved `.pub` file
at the selected public-key path. Confirm its fingerprint belongs to the owner.

On pve-02, first inspect the live node, bridge, capacity and cluster inventory:

```sh
hostname -s
pveversion
pvecm status
pvesh get /cluster/resources --type vm --output-format json
pvesm status --content images
ip link show vmbr0
free -h
```

Review and substitute `LF_STORAGE` and `LF_PUBLIC_KEY` before running the
following block. `set -e` prevents later changes if the atomic create loses an
ID race. The first command creates only a new VM configuration; importing the
verified disk is a separate step, leaving an inspectable VM if import fails.

```sh
set -eu
[ "$(hostname -s)" = pve-02 ]
LF_STORAGE=REVIEWED_PVE02_STORAGE_ID
LF_PUBLIC_KEY=/root/REVIEWED_OWNER_KEY.pub
LF_IMAGE=/var/lib/vz/template/iso/langfuse-ubuntu-20261017/ubuntu-24.04-server-cloudimg-amd64.img
test -f "$LF_PUBLIC_KEY"
ssh-keygen -lf "$LF_PUBLIC_KEY"
printf '%s  %s\n' 04e8f2461a16a44e78a370284471f29616cdd9baf1893df25807b71f985b6c94 "$LF_IMAGE" | sha256sum --check --strict
pvesh get /cluster/nextid --vmid 641
qm create 641 --name unset-langfuse --ostype l26 --memory 16384 --balloon 0 \
  --sockets 1 --cores 4 --cpu x86-64-v2-AES --scsihw virtio-scsi-pci \
  --net0 virtio,bridge=vmbr0 --serial0 socket --vga serial0 --onboot 0 --protection 1
qm set 641 --scsi0 "$LF_STORAGE:0,import-from=$LF_IMAGE,discard=on"
qm disk resize 641 scsi0 128G
qm set 641 --ide2 "$LF_STORAGE:cloudinit" --boot order=scsi0 --agent enabled=1 \
  --ciuser alex --sshkeys "$LF_PUBLIC_KEY" --ipconfig0 ip=dhcp --ciupgrade 0
qm config 641
qm cloudinit dump 641 user
qm cloudinit dump 641 network
```

These commands do not start the guest. Inspect the output: correct new disk,
128 GiB, approved public key, DHCP, no password and no unexpected reused volume.
The user-data output contains public key material only in this plan. Keep any
unexpected credential-bearing configuration out of reports and stop.

After creation and cloud-init configuration are accepted, start only VM 641:

```sh
qm start 641
```

Use the newly assigned MAC to find its DHCP lease. Do not guess an unused static
address or alter DHCP/router configuration. Establish the new guest SSH host-key
fingerprint through the trusted Proxmox console/boot output before adding it to
known hosts. `ssh-keyscan` alone is not identity verification. Keep
`StrictHostKeyChecking=yes`; do not disable it for first login. The fresh guest
generates its own host keys; no existing private key or guest password is copied.

Verify `cloud-init status --wait`, `/etc/os-release`, `lsblk`, `df -h /` and
`free -h` in the guest. Confirm filesystem growth leaves at least 100 GiB free.
Install and enable `qemu-guest-agent` from Ubuntu's signed repository after the
OS/package change is approved; the Proxmox agent setting alone does not install
the guest agent. Automatic first-boot package upgrades are disabled so package
changes can be reviewed instead of silently moving the image baseline.

## Install pinned Docker packages inside the fresh guest

Use Docker's official Ubuntu Noble APT repository with its scoped `Signed-By`
keyring, following [Docker's installation instructions](https://docs.docker.com/engine/install/ubuntu/).
Check that this is the new Ubuntu 24.04 amd64 guest and that Docker/containerd
are not already installed. If conflicting packages or existing data are found,
stop rather than uninstalling or overwriting them automatically.

Bootstrap `ca-certificates`, `curl` and `gnupg` from Ubuntu's authenticated
repositories when missing. Download the public Docker key from
`https://download.docker.com/linux/ubuntu/gpg`, check its fingerprint against
`9DC858229FC7DD38854AE2D88D81803C0EBFCD88`, and install it as
`/etc/apt/keyrings/docker.asc`. Use this new source file only when that file does
not already exist:

```text
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: noble
Components: stable
Architectures: amd64
Signed-By: /etc/apt/keyrings/docker.asc
```

`apt-get update` verifies repository signatures. Compare APT's resolved versions
and package hashes with `vm-sources.json`; an unexpected replacement is a stop,
not permission to use `latest`. Inspect the simulation before the real install:

```sh
sudo apt-get update
sudo apt-get --simulate --no-install-recommends install \
  'docker-ce=5:29.10.0-1~ubuntu.24.04~noble' \
  'docker-ce-cli=5:29.10.0-1~ubuntu.24.04~noble' \
  'containerd.io=2.4.2-4~ubuntu.24.04~noble' \
  'docker-compose-plugin=5.8.0-1~ubuntu.24.04~noble'
sudo apt-get --no-install-recommends install \
  'docker-ce=5:29.10.0-1~ubuntu.24.04~noble' \
  'docker-ce-cli=5:29.10.0-1~ubuntu.24.04~noble' \
  'containerd.io=2.4.2-4~ubuntu.24.04~noble' \
  'docker-compose-plugin=5.8.0-1~ubuntu.24.04~noble'
sudo docker version
sudo docker compose version
```

Engine/CLI were published November 16, containerd November 12 and Compose
November 17. Buildx is not needed to deploy prebuilt images and is omitted.
`--no-install-recommends` avoids silently adding unpinned optional Docker
plugins/rootless extras; normal OS dependencies still require review. Installing
Docker may start its system service; this is a guest mutation requiring approval.
Keep the daemon on its local Unix socket. Use `sudo docker` rather than granting
another account root-equivalent Docker group access automatically. Schedule
reviewed updates rather than leaving these pins indefinitely.

Copy the reviewed service directory to `/opt/langfuse`, run its quiet validation
with synthetic values, and follow [README.md](README.md). Real Langfuse credential generation and startup were subsequently authorized
and completed on this VM. Public/Pangolin web/S3 routes remain out of scope. No cloud credential, unrelated Docker login or product service
configuration is required.

## Stop and recover without deleting disks

If creation/import fails, keep the partial configuration and disks, inspect
`qm config 641` and the Proxmox task log, and record which steps succeeded. Do
not rerun the creation block blindly, reuse 641 for a different VM, force-unlock,
or destroy orphan disks to make a retry work.

For a created guest that needs to be held safely, request a graceful shutdown
and disable automatic boot:

```sh
qm shutdown 641 --timeout 120
qm set 641 --onboot 0
qm status 641
```

If shutdown times out, stop and assess; a forced power-off is not part of this
procedure. Leave the protection flag, VM configuration, cloud-init disk and all
data disks intact. Do not use `qm destroy`, disk unlink/delete, volume pruning,
or `docker compose down --volumes`. Once valuable Langfuse data exists, take and
verify backups before software/schema changes; image rollback alone cannot
reverse a migrated database.

## Execution evidence and limits

The Ubuntu GPG signature and SHA256 passed before import. Docker's repository
signature, key fingerprint and four package hashes were checked before pinned
installation. Proxmox 9.2.20 accepted the documented creation flags. The fresh
SSH host key was verified from trusted Proxmox serial output before first SSH;
DHCP assigned `10.10.0.248`. Existing guest private keys/passwords were not copied.

See [deployment.md](deployment.md) and [validation.json](validation.json) for
actual checks, package versions and operational limitations. In particular,
automatic VM boot remains disabled, no backup/restore drill has run, and the
reviewed October image still needs an explicit OS patch-maintenance pass.

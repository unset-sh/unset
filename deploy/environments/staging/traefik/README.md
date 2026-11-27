# Configure staging TLS

Traefik terminates HTTPS for `staging.unset.sh` on the connector network at `traefik:8443`, then sends requests
to `http://web:3000` on the private web network. There is no published host port. Let's Encrypt uses deSEC's
DNS-01 challenge, so issuance and renewal need outbound HTTPS and DNS, not public access to the homelab.

The staging Compose service supplies all static settings through command-line arguments. Traefik 3.7's
[static configuration methods are mutually exclusive](https://doc.traefik.io/traefik/v3.7/getting-started/configuration-overview/#the-install-configuration).
Do not mount the shared service's static `traefik.yaml` into this container or add `${ACME_EMAIL}` to a mounted
YAML file: Compose only interpolates its own document. `web.yaml` is dynamic routing configuration.

## Prepare the owner-supplied files

Alex creates and places the deSEC token. Allow DNS writes only for the `TXT` record with domain `unset.sh` and
subname `_acme-challenge.staging`, with a deny-by-default policy; keep domain creation, domain deletion and
token management disabled. deSEC's [token scoping documentation](https://desec.readthedocs.io/en/latest/auth/tokens.html#token-scoping-policies)
describes these fields. If the challenge name has a CNAME, first confirm its destination and scope the token
to the effective challenge record instead.

Mount the token read-only as `/run/secrets/desec_token`, readable by UID 65534. The environment variable
`DESEC_TOKEN_FILE` points to that file. Traefik 3.7.19 includes lego 5.6.0; its
[deSEC provider](https://github.com/go-acme/lego/blob/v5.6.0/providers/dns/desec/desec.go) reads `DESEC_TOKEN`
through lego's [file-aware environment reader](https://github.com/go-acme/lego/blob/v5.6.0/platform/env/env.go).
Do not set `DESEC_TOKEN` to a value or enable DNS client debug logging.

Set `ACME_EMAIL` to the owner's real registration contact and `ACME_STORAGE_DIR` to an absolute host path outside
the checkout. Before starting Traefik, Alex prepares that directory with owner `65534:65534` and mode `0700`,
and an initially empty `acme.json` inside it with the same owner and mode `0600`. Never truncate an existing
file. Traefik writes the ACME account, certificates and private keys there; keep this state across container
recreation and include it in restricted backups. Traefik remains read-only except for this mount. Run one
Traefik instance against it; the JSON store must not be shared between instances.

For the first issuance test, set `ACME_CA_SERVER=https://acme-staging-v02.api.letsencrypt.org/directory` and use
a separate `ACME_STORAGE_DIR`. Let's Encrypt's test certificate is not publicly trusted. After confirming the
challenge succeeds, stop Traefik, select fresh production storage, and restore
`ACME_CA_SERVER=https://acme-v02.api.letsencrypt.org/directory`. Keep verification enabled throughout; a test
certificate must not be accepted by the production Pangolin route. The
[Traefik ACME reference](https://doc.traefik.io/traefik/v3.7/reference/install-configuration/tls/certificate-resolvers/acme/)
describes resolver configuration and renewal. Do not repeatedly delete state to retry issuance.

## Connect Pangolin with certificate verification

The externally managed Newt connector joins only the staging connector network. Give it neither the Docker
socket nor access to the private web, API or data networks. Configure the Pangolin resource's HTTPS target as
`traefik`, port `8443`, with HTTP Host and TLS server name `staging.unset.sh`. Its client must validate the
certificate chain and that name against its trusted public roots.

**Pangolin compatibility is a rollout prerequisite.** Pangolin 1.25.3's
[generated transport](https://github.com/fosrl/pangolin/blob/1.25.3/server/lib/traefik/getTraefikConfig.ts#L554-L563)
sets `insecureSkipVerify: true` whenever a custom TLS server name is supplied. Its Newt target uses a tunnel
IP in the upstream URL, so setting the target's hostname alone does not solve the certificate-name mismatch.
As checked on 2026-11-27, the [upstream verification change](https://github.com/fosrl/pangolin/pull/3919) is still
open. The dashboard's server-name field alone therefore does not satisfy this deployment's TLS requirement.
Before rollout, use a released, reviewed Pangolin version that supports name and chain verification, or have
the owner review a Pangolin-side transport configuration that provides both. Inspect the effective transport
and test rejection of an untrusted certificate and a wrong name. Do not disable verification or silently patch
Pangolin to bypass this prerequisite.

The homelab's Ansible defaults currently name Pangolin 1.23.0, whose
[transport code has the same setting](https://github.com/fosrl/pangolin/blob/1.23.0/server/lib/traefik/getTraefikConfig.ts#L435-L448).
That is configuration evidence, not confirmation of the live version; inspect the running deployment before
choosing the supported correction.

This repository does not pin or install the connector. Newt's
[upstream project](https://github.com/fosrl/newt#newt) now recommends the Pangolin CLI; use the connector supported
by the existing Pangolin server, managed separately on this VM. Recreating the connector must preserve its
attachment to the staging connector network.

## Verify before opening traffic

After Alex supplies the files, render the Compose configuration and confirm that only the ACME directory is
writable by Traefik, the DNS credential is a secret-file reference, and no host port or container socket is
mounted. Start Traefik only as part of the reviewed rollout. From the connector network, verify that the
trusted certificate has `staging.unset.sh` as a DNS subject alternative name and that HTTPS reaches web with
that Host value. A different SNI name must fail the TLS handshake.

Then verify the request through Pangolin, including its effective certificate-verification setting. A working
page alone does not prove upstream verification. Restart Traefik and confirm that it serves the same stored
certificate; observe renewal before expiry and maintain the DNS token's validity. These live checks and
certificate issuance require the deployment environment and have not been performed while preparing these files.

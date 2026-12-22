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
`DESEC_TOKEN_FILE` points to that file. Traefik 3.7.23 includes lego 5.10.3; its
[deSEC provider](https://github.com/go-acme/lego/blob/v5.10.3/providers/dns/desec/desec.go) reads `DESEC_TOKEN`
through lego's [file-aware environment reader](https://github.com/go-acme/lego/blob/v5.10.3/platform/env/env.go).
Do not set `DESEC_TOKEN` to a value or enable DNS client debug logging.

Set `ACME_EMAIL` to the owner's real registration contact. Staging mounts its existing
`/var/lib/unset-staging/acme-production-20261203` directory through a concrete Compose path because
Coolify rejects environment-variable expressions in bind sources. `ACME_STORAGE_DIR` does not override
this path. Retain the directory with owner `65534:65534` and mode `0700`, and its existing `acme.json`
with the same owner and mode `0600`. Never truncate that file or recreate it when adopting Coolify.
Traefik writes the ACME account, certificates and private keys there; keep this state across container
recreation and include it in restricted backups. Traefik remains read-only except for this mount. Run one
Traefik instance against it; the JSON store must not be shared between instances.

Keep `ACME_CA_SERVER=https://acme-v02.api.letsencrypt.org/directory` for this existing certificate state.
A separate first-issuance test needs an isolated deployment with a different concrete storage path and
`ACME_CA_SERVER=https://acme-staging-v02.api.letsencrypt.org/directory`; changing an environment variable
cannot select separate storage. Let's Encrypt's test certificate is not publicly trusted. Keep verification
enabled throughout; a test certificate must not be accepted by the production Pangolin route. The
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

## Limit requests per client address

The `login` router in `web.yaml` sends `/login` and `/login/...` through the `login-per-address`
[`rateLimit`](https://doc.traefik.io/traefik/v3.7/reference/routing-configuration/http/middlewares/ratelimit/)
middleware: 20 at once and 30 a minute for one visitor address (an IPv6 address counts by its /64). Opening the form
mints a sign-in key, so this caps how many keys one address can fetch, as well as its sign-in steps. Traefik answers
429 past it. Web's own limits stay: the per-browser sign-in key, the sign-in ceiling and the site-wide limits
(`apps/web/docs/site/running.md`).

The limit keys on the rightmost `X-Forwarded-For` entry (`ipStrategy.depth: 1`). The rate limiter runs before
Traefik appends its own peer, so that entry is the address Pangolin saw. It is kept only because `websecure` trusts
the connector network (`forwardedHeaders.trustedIPs` in `compose.yaml`). Observed on 2026-12-07: every request
reaches Traefik from the connector, and without that trust Traefik replaces the forwarded address with the
connector's, so every visitor would share one bucket. The connector network holds only Traefik and the connector,
and Docker assigns their addresses, so the whole subnet is trusted rather than one address. If the network is
recreated with another subnet (create it with `--subnet 172.21.0.0/16`, as the staging README says), update the flag: until then every visitor shares the sign-in bucket.

Observed on 2026-12-10: a visitor's own `X-Forwarded-For` (one or two entries) and `X-Real-IP` are dropped, and web
receives `X-Forwarded-For: <visitor>, 172.21.0.3`, so Pangolin overwrites the header. Not yet observed: two visitors
from different addresses getting separate buckets.

The PDS's password and reset routes have a limit of their own, `password-per-address` in `pds.yaml`: 20 at once and
6 a minute for one visitor address. The PDS's built-in limits stay off, because they would count all of the API's calls
as one address; the API reaches the PDS through `pdsinternal`, which has no limit. That listener answers on every network
Traefik joins, so its route takes only addresses of `pds-api`; if that network gets another range, update the
`ClientIP` in `pds.yaml` too, or the API's PDS calls answer 404. Visitors reach the PDS in two ways,
and only one names the visitor:

- `staging.unset.ac` is an HTTPS resource in Pangolin, which sets `X-Forwarded-For`. Traefik recognises it by the TLS
  name and the connector's network and hands it to `pdsapex`, a listener on loopback that keeps that header.
- Handle names pass through Pangolin as raw TLS, so the client writes every header there. `pdssecure` keeps no
  forwarded trust, and a handle's name answers only `/.well-known/atproto-did`.

`deploy/test/edge` proves this with the real PDS, also from neighbour containers that write their own address, but not
with Pangolin: [the staging guide](../README.md#check-the-pds-from-outside) lists what to check after a deploy. If the connector network gets another subnet, update the `ClientIP` in
`pds.yaml` too: until then `staging.unset.ac` answers 404 from outside.

## Give every request a reference

Traefik makes the request id. The local plugin in
[`deploy/services/traefik/extension/src/github.com/unset-sh/requestid`](../../../services/traefik/extension/src/github.com/unset-sh/requestid)
(loaded with `--experimental.localplugins`, [local plugins](https://doc.traefik.io/traefik/v3.7/extend/extend-traefik/))
sets `X-Request-Id` to a new random UUID (version 4) on every request to `staging.unset.sh`, replacing any value the
client or Pangolin sent. The id says nothing about a service, a host or a time.

Web takes the id only from a peer in `TRUSTED_PROXY_CIDRS` and only when it is a version 4 UUID; otherwise it makes its
own. It logs it on its `http.request` line, sends it to the API, and the API passes it to the image worker and the
plugin runner. Each logs it (`http.request`, `convert.done`, `run.done`). Error pages show it as "Reference" and
nothing else: no stack trace, service name or error code.

On web's routers (`request-id-page`), a 5xx that web did not send itself, such as a 502 while web is down, becomes a
small page with the reference, and the plugin logs `http.unanswered` with the status and the id on Traefik's
standard output. Web's own responses always carry a `Content-Security-Policy` header, which is how the plugin tells
them apart. Run the plugin's tests with `go test ./...` in its folder; CI's `traefik`
job runs them on every change.

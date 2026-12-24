# Smokescreen: the outbound limit for SearXNG and Tap

Two instances of one image: `smokescreen` for SearXNG and `smokescreen-tap` for Tap. They share only their way out.

SearXNG fetches search engines and, through its native image proxy, any picture a result names. Its own image proxy
checks only that SearXNG signed the link; it does not refuse private addresses or redirects to them
([webapp.py](https://github.com/searxng/searxng/blob/21ec6283b/searx/webapp.py)). So SearXNG has no route out of its
own: it sits on `search` (the API) and `searxng-proxy` (`internal: true`), and its `outgoing.proxies` sends every
request through [Smokescreen](https://github.com/stripe/smokescreen) at `http://smokescreen:4750`.

Smokescreen ([compose](compose.yaml), `v1.0.1` by digest) resolves each destination itself and refuses loopback,
private, link-local, CGNAT (100.64.0.0/10), unspecified and IPv4-embedding IPv6 addresses (NAT64, 6to4, Teredo) by
default ([ip_policy.go](https://github.com/stripe/smokescreen/blob/v1.0.1/pkg/smokescreen/ip_policy.go)).
The command adds `0.0.0.0/8` and the reserved `192.0.0.0/24`, `198.18.0.0/15` and `240.0.0.0/4`.
`--unsafe-allow-private-ranges` stays off, and there is no ACL file, so any public address is allowed. A redirect is a
new request through the proxy, so each hop is checked again. Concurrency and request rate are capped.

The two instances alone have a way out, on `smokescreen-egress`. They run as the image's unprivileged user with a
read-only file system and no capabilities.

## Tap

Tap fetches a member's repo from the server their DID document names, and asks a handle's own domain who it belongs to.
The published image (indigo `4f47add4`) does not check those addresses
([resyncer.go](https://github.com/bluesky-social/indigo/blob/4f47add43060/cmd/tap/resyncer.go)); indigo's `main` does,
with no image yet. So Tap sits on `tap-egress` (`internal: true`), and `HTTP_PROXY` and `HTTPS_PROXY` in
[staging's override](../../environments/staging/atproto.override.yaml) send its requests through `smokescreen-tap`,
redirects included. `NO_PROXY=pds:2583` keeps the relay stream and the repo list on `pds-tap`.

- It does not limit the size of an answer: a very large repo can still fill Tap's memory.
- Go never sends loopback addresses to a proxy, so a DID document can make Tap ask itself. Its API wants its password.
- Smokescreen logs each host it is asked for, and a handle's domain is the handle. Tap's own log names DIDs already.
- Keep the proxy once Tap checks addresses itself: it is what makes `tap-egress` closed.

`deploy/test/atproto` checks it: a repo at an internal address, and an outside server that redirects to one, get no
request inside, and records still arrive.

It has no Compose healthcheck: the image is distroless with no shell or client, and the command line sets no
`/healthcheck` handler (v1.0.1 serves one only when a program embedding Smokescreen supplies it).

## Verify

From the SearXNG container on a running stack:

```sh
# No route out without the proxy.
python3 -c "import urllib.request; urllib.request.urlopen('https://example.com', timeout=5)"   # fails
# Through Smokescreen: a public site answers, private and metadata addresses are refused (407 from Smokescreen).
python3 -c "import urllib.request as u; o=u.build_opener(u.ProxyHandler({'https':'http://smokescreen:4750','http':'http://smokescreen:4750'})); print(o.open('https://example.com', timeout=5).status)"
python3 -c "import urllib.request as u; o=u.build_opener(u.ProxyHandler({'http':'http://smokescreen:4750'})); o.open('http://169.254.169.254/', timeout=5)"   # 407
```

On Kubernetes ([manifest](kubernetes.yaml)) the same limit is two rules in the
[K3s staging's network.yaml](../../environments/k3s-staging/app/network.yaml): SearXNG may reach only Smokescreen and DNS;
Smokescreen may reach ports 80 and 443 of `0.0.0.0/0` except the private and reserved ranges. `network-test.sh` there
makes these checks. Tap has no instance on K3s: its rule lets it reach nothing outside.

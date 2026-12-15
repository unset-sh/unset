# Smokescreen: SearXNG's outbound limit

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

Smokescreen alone has a way out, on `smokescreen-egress`. It runs as the image's unprivileged user with a read-only
file system and no capabilities.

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

On Kubernetes the same limit is two NetworkPolicies: SearXNG may reach only Smokescreen and DNS; Smokescreen may reach
`0.0.0.0/0` except the private ranges.

# Traefik instructions

Apply the [deployment instructions](../../AGENTS.md) and the selected environment's routing/TLS guide.

## Task routing

Tool names and profiles refer to [the installed catalog](../../../.agents/tools/README.md) and [profile files](../../../.agents/tools/profiles/). Use the smallest relevant tool set; optional MCP profiles require client activation and any stated authentication. Run launcher commands from the repository root.

| When                                                   | Read                                                                                | Tools when needed                                                                                      |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Changing Compose, network membership or service mounts | [docker-compose-patterns](../../../.agents/skills/docker-compose-patterns/SKILL.md) | Docker Compose config/inspection for the selected environment; Trivy for supported config checks.      |
| Reviewing ingress, proxy identity or TLS trust         | [code-review-security](../../../.agents/skills/code-review-security/SKILL.md)       | Targeted TLS/HTTP probes on an authorized endpoint; Chrome DevTools only for browser-visible symptoms. |

Use official documentation for the pinned Traefik version; no dedicated Traefik skill is installed.

## Local rules

- Review static/dynamic configuration, middleware, networks and trust together. Preserve the file provider, unprivileged user, read-only filesystem, no runtime socket and minimal access logging.
- Keep public ingress separate from private service networks and administrative APIs/dashboard closed unless explicitly reviewed.
- Verify certificate chains and hostnames. Review DNS-01 scope, key storage permissions, issuance, renewal and recovery without reading private keys/tokens.
- Trust forwarded headers only when network controls identify the exclusive proxy and it replaces incoming claims. Broad private CIDRs and Docker Desktop loopback relays are not proxy identity.
- Resolve staging's Pangolin certificate-verification prerequisite before opening traffic; custom SNI alone is insufficient. Follow the [staging routing guide](../../environments/staging/traefik/README.md).
- The optional Docker Desktop host-proxy example is unverified and not portable production guidance. Preserve secure cookies/TLS and the intended host-listener boundary.

## Completion checks

Review the complete forwarding chain. In an authorized disposable environment, verify intended routes/trust
roots, rejection of an unrelated certificate, renewal/readiness and rollback. Distinguish configuration review
from observed runtime evidence.

# AGENTS.md: Traefik

Read the [deployment instructions](../../AGENTS.md) and the selected environment's routing/TLS guide.

## Rules

- Follow official documentation for the pinned version. Review static configuration, dynamic routes, middleware, network membership and TLS trust together.
- Preserve the current file-provider setup: no container-runtime socket, unprivileged user, read-only filesystem and no unnecessary access logs or administrative exposure.
- Keep public ingress and private service networks separate. Do not expose dashboards or administrative APIs without a reviewed requirement and access boundary.
- Do not disable certificate-chain or hostname verification to make routing work. Review certificate issuance, DNS-01 scope, storage permissions, renewal and recovery without reading or printing private keys/tokens.
- Forwarded headers are trustworthy only when network controls identify the exclusive trusted proxy and it replaces incoming claims. A broad private CIDR or Docker Desktop loopback relay is not proxy identity.
- Staging's Pangolin upstream certificate-verification prerequisite must be resolved before exposing traffic. Custom SNI alone is not evidence of verification; follow `deploy/environments/staging/traefik/README.md`.
- The local Docker Desktop host-proxy example is optional and unverified, not a portable production pattern. Do not widen the host listener or weaken secure-cookie/TLS protections to make it work.

## Verification

Review configuration with its environment and actual forwarding chain. When authorized to run a disposable environment, verify routing, intended trust roots, rejection of an unrelated certificate, renewal/readiness and rollback. Report configuration-only checks separately from observed runtime behaviour.

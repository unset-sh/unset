# Agents and the MCP server

Agents such as Claude reach a member's Unset data through an MCP server at `https://<web origin>/mcp`. The member
allows each agent once, and the agent then holds an OAuth access token for that member. This is a first slice: one
read tool, so the permission boundaries can be tested before more tools arrive.

## How an agent connects

Better Auth's MCP plugin (`@better-auth/mcp` 1.7.30, built on `@better-auth/oauth-provider`) is the authorization
server, configured in `apps/api/src/libs/auth/better-auth.ts`.

1. The agent calls `/mcp` without a token. The answer is 401 with a `WWW-Authenticate` header that points at
   `/.well-known/oauth-protected-resource/mcp`, which names the authorization server and the scopes it supports.
2. The agent identifies itself with a Client ID Metadata Document: its client id is an https URL that serves its
   name and redirect URIs. The API fetches it through the egress guard (`agentClientMetadata` policy), from public
   addresses only. Dynamic client registration is off.
3. The agent sends the member's browser to `/api/auth/oauth2/authorize`. Web's `/connect` page signs the member in if
   needed, shows the agent and what it asks for, and records the answer.
4. The agent exchanges the code (with PKCE) at `/api/auth/oauth2/token` for an access token bound to the `/mcp`
   resource. The token is a JWT signed with the jwt plugin's key, kept in `auth.jwks`. A key signs for 90 days; the
   next token then gets a new one, and the old key stays in the JWKS for 30 more days so the tokens it signed still verify.

The API itself is never public. Web forwards these paths to it, and the API answers only the ones named in
`apps/api/src/modules/agents/index.ts`; every other Better Auth path stays reachable through `auth.api` alone.

In web, authorize and `/connect` are ordinary SvelteKit routes, as they read the member's session. The other
protocol calls (`/mcp`, token, revoke and the metadata) carry no cookie, and a token request is a form post with no
`Origin`, which SvelteKit's Origin check would refuse. `server.ts` hands exactly those paths to
`apps/web/src/lib/server/agents/lane.ts`, outside SvelteKit: each path's methods, a 64 KiB body cap and the `agents`
rate limit (`agentClients` for token and revoke) apply, cookies are dropped, and the rest goes to the API. Every page
keeps SvelteKit's Origin check.

Whether the edge should send these paths to the API directly is still open. This boundary stays until Alex decides.

## Tools and permissions

Each tool in `apps/api/src/modules/agents/tools.ts` names the one scope it needs. A token lists only the tools its
scopes allow, and a tool runs for the token's member, never for a DID in its arguments. Before a tool runs, the
token's signature, issuer, audience and expiry are checked, the member must still have an account, and the member's
consent for that agent must still cover every scope the token carries. The consent check is one indexed query on
each call, never cached.

| Tool           | Scope          | Reads                                                                |
| -------------- | -------------- | -------------------------------------------------------------------- |
| `profile_read` | `profile.read` | The member's own profile and page as a signed-out visitor sees them. |

A later tool that reads more, such as cards for friends or data in the member's private space, comes with its own
scope and an OpenFGA grant (until N13, [what changes](current-status.md#rules-that-are-changing)) for the agent that is checked together with the member's own permission, the same way
plugin installations work. `apps/api/src/libs/auth/agents.integration.test.ts` holds the boundary tests every
new tool extends.

## Connected agents

Settings › Security lists every agent that can act for the member (`GET /me/agents`): its name, the scopes allowed,
when it connected and when it last got a token. Access tokens are JWTs and are not stored, so "last used" is the
newest stored token: a refresh token, or an opaque access token. The API deletes expired tokens hourly
(`libs/auth/agent-token-sweep.ts`), so an agent that stayed away shows only when it connected. Disconnect (`DELETE /me/agents/:clientId`) deletes
the member's consent and every refresh and access token of that agent in one transaction. The agent's next MCP call
is refused, even with an access token that has not expired, and it has to ask the member again to reconnect.
Disconnecting needs no passkey step, since it only removes access. Another member's agent answers `not_found`. A call
already running when the member disconnects still finishes, and a token refresh that races the delete can leave a
token behind; the consent check refuses it on its first call, since its consent is gone.

Each agent connection (a member and an agent) may make 300 MCP calls an hour (`AGENT_CALLS_PER_HOUR` in
`apps/api/src/modules/agents/contracts.ts`), counted in a fixed one-hour window on the queue Valkey under
`agent-budget:<member>:<sha256 of the client id>`, or in the API process when no queue Valkey is configured (then each API process counts on its own, so it is not a deployment-wide limit). The call
after the last one answers 429 with `Retry-After` and a JSON-RPC error. If the count cannot be read, the call is
refused with 503 and the failure is logged: agent access is optional, a limit that silently stops counting is not.

Signing out does not disconnect agents: an agent's access is meant to outlive a browser session (`offline_access`).

## Known limits

- Agent sessions become their own kind, apart from browser sessions; the rules any mechanism meets are in
  [decision 0003](decisions/0003-agent-sessions-are-their-own-kind.md).
- An access token lasts an hour (the oauth-provider default). A disconnect stops it at once.
- The `agents` rate limit in web counts per address. Hosted MCP clients that share an address share its bucket.
- Authorize, token and revoke share a stricter limit, `agentClients`: 20 at once and 20 a minute for one address. The
  authorization server looks an agent up by the address it names, and allows 120 such lookups a minute for everybody
  before it knows the agent is real ([better-auth#11949](https://github.com/better-auth/better-auth/issues/11949)).
  Several addresses together can still use them up.
- The lane answers no CORS preflight, so an agent that runs in a browser cannot connect yet.

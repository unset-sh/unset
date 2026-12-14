# Agents and the MCP server

Agents such as Claude reach a member's Unset data through an MCP server at `https://<web origin>/mcp`. The member
allows each agent once, and the agent then holds an OAuth access token for that member. This is a first slice: one
read tool, so the permission boundaries can be tested before more tools arrive.

## How an agent connects

Better Auth's MCP plugin (`@better-auth/mcp` 1.7.25, built on `@better-auth/oauth-provider`) is the authorization
server, configured in `apps/api/src/adapters/auth/better-auth.ts`.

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
rate limit apply, cookies are dropped, and the rest goes to the API. Every page keeps SvelteKit's Origin check.

## Tools and permissions

Each tool in `apps/api/src/modules/agents/tools.ts` names the one scope it needs. A token lists only the tools its
scopes allow, and a tool runs for the token's member, never for a DID in its arguments. Before a tool runs, the
token's signature, issuer, audience and expiry are checked, and the member must still have an account.

| Tool           | Scope          | Reads                                                                |
| -------------- | -------------- | -------------------------------------------------------------------- |
| `profile_read` | `profile.read` | The member's own profile and page as a signed-out visitor sees them. |

A later tool that reads more, such as cards for friends or data in the member's private space, comes with its own
scope and an OpenFGA grant for the agent that is checked together with the member's own permission, the same way
plugin installations work. `apps/api/src/adapters/auth/agents.integration.test.ts` holds the boundary tests every
new tool extends.

## Known limits

- An access token lasts an hour (the oauth-provider default). Refusing or removing an agent stops new tokens and
  refreshes, but a token already issued keeps working until it expires.
- The `agents` rate limit counts per address. Hosted MCP clients that share an address share its bucket.
- The lane answers no CORS preflight, so an agent that runs in a browser cannot connect yet.

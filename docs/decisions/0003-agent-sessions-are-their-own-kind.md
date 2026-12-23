# 0003. Agent sessions are their own kind

Status: accepted (2026-12-14, Alex on a call: the answers to the open questions below, "send them to Ponytail"). Date:
2026-12-15.

## Context

An agent such as Claude reaches a member's data through the MCP server ([docs/agents.md](../agents.md)). Its access is
an OAuth grant from Better Auth's oauth-provider plugin: a consent row, refresh tokens, and access tokens that are
JWTs and are not stored.

- The token rows point at the member's browser session. `oauthRefreshToken.sessionId` and `oauthAccessToken.sessionId`
  reference `auth.session` with `ON DELETE SET NULL` (`apps/api/src/adapters/auth/schema.ts:262-263`, `303-304`;
  `apps/api/src/adapters/postgres/migrations/20261208230804_agent_oauth/migration.sql:182`, `191`). Signing out deletes
  the session row and leaves the tokens, so agent access already outlives sign-out, by a foreign key's side effect
  rather than by design.
- The one tool, `profile_read`, reads what a signed-out visitor sees (`apps/api/src/modules/agents/tools.ts`). A tool
  that reads more needs its own scope and an OpenFGA grant for the agent, checked with the member's own permission
  (docs/agents.md, "Tools and permissions").
- Work package P10 (connected agents) added the list (`GET /me/agents`) and the disconnect (`DELETE /me/agents/:clientId`) in
  `apps/api/src/modules/agents/index.ts`, a consent check on every MCP call that refuses a token issued before the
  newest consent or carrying a scope it no longer covers (`apps/api/src/adapters/auth/agents.ts:81-106`), and a budget
  of 300 calls an hour for each member and agent (`AGENT_CALLS_PER_HOUR`, `apps/api/src/modules/agents/contracts.ts`).
- Work package P09 (browser sessions) adds "end all other sessions" (PR #840, open), which ends agents too, for now.
- Work package P08 (export and erasure) made the export list the member's agent consents (`apps/api/src/modules/account/export.ts`), and account
  erasure removes tokens and consents through the user row's cascades (`apps/api/src/adapters/auth/user-erasure.ts`).

## Decision

Alex's decision 4 (2026-12-14), as the work package records it: "agent access survives sign-out; agent sessions become
a separate kind from member sign-in sessions; the mechanism (API keys, MCP server sessions or other) is designed when
agents come in over MCP."

This record fixes what an agent session is and the invariants below. It does not pick a mechanism. A later record picks
one, against these invariants, when the trigger in the open questions is reached.

## Invariants

Any mechanism meets every one of these.

1. An agent session belongs to one member and one agent client. It never belongs to a browser session and holds no
   reference to one.
2. Signing out of a browser, or a browser session expiring, does not end it.
3. It ends on disconnect, on account deletion, on "Disconnect all agents", on account recovery, when the member's
   PDS grant ends, and at its own idle and absolute limits (answers 1, 3 and 4).
4. A disconnect refuses the agent's next call, even with an unexpired token (P10's live consent check).
5. It has a call budget. For now that is 300 calls an hour for each member, shared by all their agents (answer 9),
   in place of P10's budget for each connection.
6. It appears in `GET /me/agents`, and the member can disconnect it there.
7. It carries only the scopes the member consented to, and loses a scope when the consent no longer covers it.
8. A tool that reads non-public data needs an OpenFGA grant for the agent, checked together with the member's own
   permission.
9. It never shares a credential store with browser sessions: no table, cookie or token type is used by both.
10. A check that cannot answer, such as the consent query or the budget read, refuses the call (today a 503 that is
    logged, docs/agents.md "Connected agents").

## Consequences

- P09's "end all other sessions" becomes two actions, "Sign out other browsers" and "Disconnect all agents", with no
  passkey step (answer 4).
- Settings › Security changes to match: browser sessions and connected agents stay separate lists. The agents list
  shows each agent's last use, and the member can tick any number of agents and disconnect just those (answers 4
  and 6).
- A new agent connection sends an inbox notice and an email (answer 5).
- The budget moves from each connection to each member (answer 9).
- P10's tests in `apps/api/src/adapters/auth/agents.integration.test.ts` ("an agent connection" and "the consent
  behind a connection, as stored") are the acceptance tests for whichever mechanism wins. A mechanism that cannot pass
  them unchanged in meaning is not accepted.
- Rolling back: reverting this record changes no data. Tokens keep their `SET NULL` session link and today's
  behaviour stays. Once a mechanism has migrated existing rows (open question 7), reverting it is that record's
  rollback, not this one's.
- Until a mechanism is chosen, today's behaviour stands: oauth-provider tokens, the `SET NULL` link, and P09 ending
  agents with other sessions.

## Options to judge later

This takes the place of the template's "Alternatives considered", since nothing is chosen yet. Listed, not ranked. Each is judged against the invariants, the stack rule (Bun, Elysia, Better Auth, atproto; OpenFGA
only for finer permissions) and simplicity.

- **oauth-provider tokens without the session link.** Keep today's tables and flow and drop `sessionId` from the token
  rows, so nothing ties an agent to a browser.
- **Better Auth API keys.** A key per member and agent, issued after consent, with its own store, scopes and limits.
- **MCP server sessions.** Sessions the MCP server keeps for each connection, created from the OAuth grant and ended
  on their own terms.
- **Other.** Any mechanism that meets the invariants within the stack rule.

## Open questions

Each answer is Alex's, given on a call on 2026-12-14.

1. **Lifetimes.** What are an agent session's idle and absolute limits? Does it end with the member's PDS session,
   like P09's member sessions (Alex chose the PDS limit on 2026-12-14), or have its own limit?
   **Answer:** its own limits. The access token lasts an hour, the refresh token rotates, and the session ends after
   90 days unused or after one year at most.
2. **Trigger.** Which event is "agents come in over MCP": the first tool that reads non-public data, the first that
   writes, or the first outside agent client? Name it.
   **Answer:** the first agent tool that reads non-public data.
3. **What else ends it.** Besides disconnect and deletion: a consent change, a scope removed from the server, the
   member's PDS grant ending, or a lost-passkey reset (work package P26, account recovery)?
   **Answer:** a scope change cuts only what the consent no longer covers; the PDS grant ending ends the session;
   account recovery ends every agent session.
4. **End everything.** Split into "end my sessions" and "disconnect all agents", or keep one action? What does each
   need: a passkey step-up or none?
   **Answer:** two buttons, "Sign out other browsers" and "Disconnect all agents", neither with a passkey step, plus
   checkboxes on the connected-agents list to disconnect any chosen agents.
5. **Notices.** Does a new agent connection notify the member's other sessions, as a new sign-in does?
   **Answer:** yes, an inbox notice and an email.
6. **Data kept.** How agent sessions appear in the export (P08 added consents), what erasure removes, and how long
   last-use times are kept.
   **Answer:** the export lists connections, scopes and dates; erasure removes everything. The last-use time is kept
   only while the agent is connected, and each row of the connected-agents list shows it, as browser sessions do.
7. **Existing rows.** What happens to tokens issued before the change: kept, migrated, or ended once with a notice?
   **Answer:** end them, with no notice; only staging test accounts hold them.
8. **Proof of possession.** Should agent tokens be bound with DPoP (`oauthClient.dpopBoundAccessTokens` is in the
   schema) before writing tools land?
   **Answer:** required before the first agent tool that can write, not now. Check the MCP specification's July 2026
   revision and Better Auth's DPoP support at that point.
9. **Budget.** Per connection only, or also per member across all their agents?
   **Answer:** 300 calls an hour for each member in total, shared by all their agents, until shown to be wrong.

## Revisit when

The first agent tool that reads non-public data is planned (answer 2): write the record that picks the mechanism,
and supersede this one if the invariants change.

// The web process's rate-limit policies. Each entry is a
// token bucket: `capacity` at once, refilled at `refillPerSec`. A route names one of these in routes.ts; a page that
// needs a new policy adds it here.
import { definePolicies, type PolicyTable } from "../index.ts";

/** The site-wide page ceiling: 30000 at once, 500 a second. It guards the process and the PDS against a flood from many addresses. */
const SITE_CEILING = { capacity: 30_000, refillPerSec: 500, scope: "global" } as const;

/** The page limit for one address. */
const PAGE_IP = { capacity: 60, refillPerSec: 300 / 60, scope: "ip" } as const;
/** The page limit for one signed-in member whatever their address: 300 at once and 10 a second. */
const PAGE_DID = { capacity: 300, refillPerSec: 10, scope: "did" } as const;

export const policies = definePolicies({
  default: [PAGE_IP, SITE_CEILING, PAGE_DID],
  // A profile save writes to the member's PDS: the page limits, and 30 a minute for one member whatever their address.
  profile: [PAGE_IP, SITE_CEILING, { capacity: 30, refillPerSec: 30 / 60, scope: "did" }],
  // A plugin run starts a container: the profile limits, in their own per-member bucket so runs never spend saves.
  plugins: [PAGE_IP, SITE_CEILING, { capacity: 30, refillPerSec: 30 / 60, scope: "did" }],
  // Sending and checking confirmation codes (an email to any address, a code that confirms): the page limits, and 10
  // at once and 5 a minute for one member, however many sessions they open.
  codes: [PAGE_IP, SITE_CEILING, { capacity: 10, refillPerSec: 5 / 60, scope: "did" }],
  // The security page's other changes (passkeys, chat passkeys, signed-in browsers, the ways to confirm): the page
  // limits, and 30 at once and 30 a minute for one member, in their own bucket so they never spend the codes limit.
  security: [PAGE_IP, SITE_CEILING, { capacity: 30, refillPerSec: 30 / 60, scope: "did" }],
  // An agent's protocol calls (agents/lane.ts): an MCP session sends a few calls a tool use. 120 at once and 2 a second
  // for one address, under a site-wide ceiling apart from pages'. The API checks each call's token.
  agents: [
    { capacity: 120, refillPerSec: 2, scope: "ip" },
    { capacity: 3_000, refillPerSec: 50, scope: "global" },
  ],
  // The agent calls that look an agent up by the address it names (authorize, token, revoke), which anyone may send. The
  // authorization server fetches at most 120 such addresses a minute for everybody, made-up ones too, so one address
  // gets 20 at once and 20 a minute of the three together. Members of one hosted agent share its address.
  agentClients: [
    { capacity: 20, refillPerSec: 20 / 60, scope: "ip" },
    { capacity: 3_000, refillPerSec: 50, scope: "global" },
  ],
  // What a space host tells of its members' spaces (agents/lane.ts). One address speaks for every member of that host and
  // sends each change once, so one refused here is not heard of until the daily sweep: 600 at once and 50 a second. Web
  // cannot tell a host's word from a stranger's, so its own ceiling is as wide as the pages', and the narrow one is in
  // the API, behind the token (apps/api/src/shared/ingestion/notice-limit.ts).
  spaceNotices: [{ capacity: 600, refillPerSec: 50, scope: "ip" }, SITE_CEILING],
  login: [{ capacity: 10, refillPerSec: 10 / 60, scope: "ip" }],
  // "Sign in again" (routes/login/again): a signed-in member starts a new authorization at their account's server. The
  // page limits, and 5 at once and 10 an hour for one member; the session names them, so no sign-in key is needed.
  signInAgain: [PAGE_IP, SITE_CEILING, { capacity: 5, refillPerSec: 10 / 3600, scope: "did" }],
  // Minting a sign-in key (`loginKey`, socket mode only): half the sign-in ceiling's rate, as each sign-in is two steps.
  loginKey: [{ capacity: 300, refillPerSec: 5, scope: "global" }],
  // Library image files (routes/images): a page of pictures asks for up to a hundred at once, and each read reaches
  // the owner's PDS, so 200 at once and 10 a second for one address, under their own ceiling apart from pages'.
  // A signed-in member reading a private card's picture counts the same for their DID.
  images: [
    { capacity: 200, refillPerSec: 10, scope: "ip" },
    { capacity: 5_000, refillPerSec: 200, scope: "global" },
    { capacity: 200, refillPerSec: 10, scope: "did" },
  ],
  // Asking one member to be friends, keyed by the pair: after a decline or a withdrawal, one more ask (room for a retry),
  // then one every 12 hours, so asking again and again never floods them.
  friendAsk: [{ capacity: 2, refillPerSec: 1 / (12 * 60 * 60), scope: "did" }],
  // Founding a community makes a group and a did:plc on the host, which limits founding per address, and every
  // founding reaches it from unset's one address: 5 at once and 5 a day for one member, so one cannot spend it for all.
  communities: [PAGE_IP, SITE_CEILING, { capacity: 5, refillPerSec: 5 / 86_400, scope: "did" }],
  // Asking to join a community with its form, and changing a community's settings: each as many as founding, counted
  // apart, so neither spends a member's foundings nor the other.
  communityJoins: [PAGE_IP, SITE_CEILING, { capacity: 5, refillPerSec: 5 / 86_400, scope: "did" }],
  communitySettings: [PAGE_IP, SITE_CEILING, { capacity: 5, refillPerSec: 5 / 86_400, scope: "did" }],
  // A report from the form anyone can use (routes/report): the page limits, and for a member, whose report goes through
  // their own server, 30 at once and 30 a minute, in their own bucket so it never spends their saves.
  report: [PAGE_IP, SITE_CEILING, { capacity: 30, refillPerSec: 30 / 60, scope: "did" }],
  // Beside that, a report a signed-out visitor sends, which unset files with its moderators in its own name: 5 at once
  // and 10 an hour for one address, and 60 at once and one every 10 s for the whole site, so a flood never buries
  // Ozone's queue. A member's report never counts here, so visitors cannot use it up for them. In socket mode the edge
  // holds the per-address part (deploy/environments/staging/traefik/web.yaml).
  visitorReport: [
    { capacity: 5, refillPerSec: 10 / 3600, scope: "ip" },
    { capacity: 60, refillPerSec: 1 / 10, scope: "global" },
  ],
  // A browser's error reports (routes/client-errors): a page sends at most 5, so 10 at once and 10 a minute for one
  // address, and 600 at once and 10 a second for the whole site, so a broken release never floods the log.
  clientErrors: [
    { capacity: 10, refillPerSec: 10 / 60, scope: "ip" },
    { capacity: 600, refillPerSec: 10, scope: "global" },
  ],
  // Dismissing and marking the inbox seen: the page limits, and 120 a minute for one member.
  notifications: [PAGE_IP, SITE_CEILING, { capacity: 120, refillPerSec: 120 / 60, scope: "did" }],
  // Web search: each one reaches SearXNG and the engines behind it, which block an address that asks too often. 20 at
  // once and 20 a minute for one member (typing pauses about twice a query), and 5 a second for the whole site.
  search: [
    PAGE_IP,
    { capacity: 300, refillPerSec: 5, scope: "global" },
    { capacity: 20, refillPerSec: 20 / 60, scope: "did" },
  ],
  // What those searches ask upstream, each worth the sources it asks (MAX_SEARCH_SOURCES at most): 120 at once and 120 a
  // minute for one member, which is 20 searches of the web's six usual sources or 10 of twelve. The site's 30 a second
  // stay under Smokescreen's 50 requests a second (deploy/services/smokescreen), as some sources take two.
  searchSources: [
    { capacity: 300, refillPerSec: 30, scope: "global" },
    { capacity: 120, refillPerSec: 120 / 60, scope: "did" },
  ],
});

export type PolicyName = keyof typeof policies;

/** The catalog code a refusal by `name` answers with: its own where the generic text would mislead. */
export const refusalOf = (name: PolicyName): "http.rate_limited" | "security.busy" =>
  name === "security" ? "security.busy" : "http.rate_limited";

/** The site-wide ceiling on sign-in steps when the edge is the per-client layer: 600 at once, 10 a second. */
const SIGN_IN_CEILING = { capacity: 600, refillPerSec: 10, scope: "global" } as const;

/**
 * Per-browser sign-in limit in socket mode, keyed by the `__Host-login_attempt` cookie (hooks.server.ts) because the
 * peer address is the proxy's. Same size as the per-IP login entry: 10 at once, 10 a minute.
 */
const SIGN_IN_CLIENT = { capacity: 10, refillPerSec: 10 / 60, scope: "client" } as const;

/** The table without its per-address entries, for socket mode, where every request has the edge's address. */
function withoutAddressEntries(table: PolicyTable): PolicyTable {
  const kept = Object.entries(table).map(([name, policy]) => {
    const entries = policy.filter((entry) => entry.scope !== "ip");
    return [name, name === "login" ? [SIGN_IN_CLIENT, ...entries, SIGN_IN_CEILING] : entries] as const;
  });
  return definePolicies(Object.fromEntries(kept));
}

/** Per address in `header` mode (the edge names the client). In `socket` mode, ceilings, and a per-cookie sign-in limit. */
export const policiesFor = (mode: "header" | "socket"): PolicyTable =>
  mode === "socket" ? withoutAddressEntries(policies) : policies;

// The web process's rate-limit policies. Each entry is a
// token bucket: `capacity` at once, refilled at `refillPerSec`. A page names one of these in its policy.ts; a page that
// needs a new policy adds it here.
import { definePolicies, type PolicyTable } from "../index.ts";

/**
 * The site-wide page ceiling, sized for thousands of members: 30000 at once, 500 a second. That is 1000 members each clicking every 2 seconds, or 5000 at a page
 * every 10 seconds. It guards the process and the PDS against a flood from many addresses; the edge limits each one.
 */
const SITE_CEILING = { capacity: 30_000, refillPerSec: 500, scope: "global" } as const;

/** The page limit for one address. */
const PAGE_IP = { capacity: 60, refillPerSec: 300 / 60, scope: "ip" } as const;
/**
 * The page limit for one signed-in member whatever their address, the only one behind the edge (socket mode): 300 at
 * once and 10 a second, so no one member can spend more than a fiftieth of the site ceiling.
 */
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
  login: [{ capacity: 10, refillPerSec: 10 / 60, scope: "ip" }],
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
  // Dismissing and marking the inbox seen: the page limits, and 120 a minute for one member.
  notifications: [PAGE_IP, SITE_CEILING, { capacity: 120, refillPerSec: 120 / 60, scope: "did" }],
  // Web search: each one reaches SearXNG and the engines behind it, which block an address that asks too often. 20 at
  // once and 20 a minute for one member (typing pauses about twice a query), and 5 a second for the whole site.
  search: [
    PAGE_IP,
    { capacity: 300, refillPerSec: 5, scope: "global" },
    { capacity: 20, refillPerSec: 20 / 60, scope: "did" },
  ],
});

export type PolicyName = keyof typeof policies & string;

/** The catalog code a refusal by `name` answers with: its own where the generic text would mislead. */
export const refusalOf = (name: PolicyName): "http.rate_limited" | "security.busy" =>
  name === "security" ? "security.busy" : "http.rate_limited";

/**
 * The site-wide ceiling on sign-in steps when the edge is the per-client layer: 600 at once, 10 a second,
 * so about 300 sign-ins a minute, each POST /login and its callback.
 */
const SIGN_IN_CEILING = { capacity: 600, refillPerSec: 10, scope: "global" } as const;

/**
 * Per-browser sign-in limit in socket mode. The peer address is the proxy for every visitor, so the per-IP entry
 * cannot be used, and a forwarding header is not a client. The key is the `__Host-login_attempt` cookie web mints
 * on GET /login and checks (hooks.server.ts); a sign-in step without one is refused before the limiter. Same size as the per-IP login entry: 10 at once, 10 a minute. The ceiling stays.
 */
const SIGN_IN_CLIENT = { capacity: 10, refillPerSec: 10 / 60, scope: "client" } as const;

/**
 * The table without its per-address entries, for socket mode: behind the edge every request has the edge's
 * address, so an `ip` entry would be one bucket for everyone. `login` keeps a per-client cookie bucket and the
 * sign-in ceiling; per-DID entries stay.
 */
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

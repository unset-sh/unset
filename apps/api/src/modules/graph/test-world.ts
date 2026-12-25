// Test support: an in-memory stand-in for members' private spaces, inboxes, lists and public repos, as the graph's ports.
import { recordCid } from "@unset-sh/lexicons";
import type { Did } from "../../shared/identity/index.ts";
import { type AccessEnded, type Closing, type Ended, GIVES_UP, type LeftAdmission, TO_TELL } from "./contracts.ts";
import { shownAs } from "./ended.ts";
import { createGraph as graphOver, type GraphPorts, INBOX } from "./graph.ts";
import { createHandshake } from "./handshake.ts";
import { DELIVERY, isUnfinished } from "./types.ts";

export const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
export const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
/** Read by `world`, so that a file can run another file's cases with it on. */
export const PORTABLE = { on: false };
/** Whether everybody's data server counts as another than ours. */
export const ELSEWHERE = { on: false };
export const C = "did:plc:cccccccccccccccccccccccc" as Did;

/** What a page opened now would call the friend request `from` left `me`; a name of none when there is none to read. */
export async function requestShown(ports: GraphPorts, me: Did, from: Did): Promise<string> {
  const read = await createHandshake(ports).readRequest(ports.reader, me, from);
  return (read.ok ? shownAs(read) : undefined) ?? "id:none";
}
/** The graph, whose `answer` is to what a page opened just before it shows, unless the test says what was shown. */
export function createGraph(ports: GraphPorts) {
  const graph = graphOver(ports);
  return {
    ...graph,
    answer: async (me: Did, other: Did, approved: boolean, shown?: string) =>
      graph.answer(me, other, approved, shown ?? (await requestShown(ports, me, other))),
  };
}
export type Graph = ReturnType<typeof createGraph>;

/** `portable`: whether friendships are also kept in the records other apps read. */
export function world(chatKeeps = true, portable = PORTABLE.on) {
  const own = new Map<string, unknown>(); // did collection rkey
  const repo = new Map<string, unknown>(); // did collection rkey, the public repo
  const spaces = new Map<string, unknown>(); // space writer collection rkey
  const lists = new Map<string, Set<string>>(); // did type
  const told: string[] = [];
  const pending: Did[] = [];
  const ahead = new Set<Did>(); // members a change under way asked a visit for
  const chat: string[] = [];
  const gone = new Set<string>(); // members whose grant ended
  const inactive = new Set<Did>(); // members whose host does not serve their account
  const ended = Promise.resolve({ ok: false as const, failure: "session_ended" as const });
  const earlier = new Set<string>(); // members who have not agreed to the records other apps read
  const refused = new Set<string>(); // record keys no data server takes
  const open = new Set<string>(); // members whose private space another app opened, which takes nothing new then
  const lacks = (did: string, collection: string) =>
    gone.has(did)
      ? ended
      : earlier.has(did) && collection.startsWith("sh.unset.friendship.")
        ? Promise.resolve({ ok: false as const, failure: "scope_missing" as const })
        : undefined;
  const localMembers = new Set<Did>([A, B, C]);
  /** What is said of an account's profile, where that is not what `localMembers` says of the account. */
  const profiles = new Map<Did, "yes" | "no" | "unknown">();
  const discoveryFailures = new Map<Did, "not_found" | "unavailable" | "unsupported">();
  let clock = 0;
  let key = 0;
  const ok = <T>(value: T) => Promise.resolve({ ok: true as const, value });
  const list = (did: string, type: string) => {
    const held = lists.get(`${did} ${type}`) ?? new Set<string>();
    lists.set(`${did} ${type}`, held);
    return held;
  };
  const ports: GraphPorts = {
    own: {
      get: (did, c, r) =>
        gone.has(did) ? ended : ok(own.has(`${did} ${c} ${r}`) ? { value: own.get(`${did} ${c} ${r}`) } : null),
      getAll: (did, keys) =>
        gone.has(did)
          ? ended
          : ok(keys.map(([c, r]) => (own.has(`${did} ${c} ${r}`) ? { value: own.get(`${did} ${c} ${r}`) } : null))),
      list: (did, c) =>
        ok(
          [...own]
            .filter(([k]) => k.startsWith(`${did} ${c} `))
            .map(([k, value]) => ({ rkey: k.split(" ")[2] as string, value })),
        ),
      put: (did, c, r, v) =>
        open.has(did) ? Promise.resolve({ ok: false, failure: "failed" }) : ok(own.set(`${did} ${c} ${r}`, v)),
      remove: (did, c, r) => ok(own.delete(`${did} ${c} ${r}`)),
      refuseLate: (did) => (gone.has(did) ? ended : ok(undefined)),
    },
    foreign: {
      create: (did, space, c, r, v) => {
        const at = `${space} ${did} ${c} ${r}`;
        if (refused.has(r)) return Promise.resolve({ ok: false, failure: "failed" });
        return lacks(did, c) ?? ok(!spaces.has(at) && spaces.set(at, v) !== undefined);
      },
      put: (did, space, c, r, v) => lacks(did, c) ?? ok(spaces.set(`${space} ${did} ${c} ${r}`, v)),
      remove: (did, space, c, r) => lacks(did, c) ?? ok(spaces.delete(`${space} ${did} ${c} ${r}`)),
    },
    members: {
      ensure: (did, type) => ok(`at:space/${did}/${type}/self`),
      add: (did, type, dids) => {
        if (gone.has(did)) return ended;
        dids.forEach((d) => list(did, type).add(d));
        return ok({ repeated: false });
      },
      remove: (did, type, dids) => {
        if (gone.has(did)) return ended;
        // Those barred are on the inbox's list too, as its host keeps it.
        dids.forEach((d) => list(did, type === INBOX ? "barred" : type).delete(d));
        return ok({ repeated: false });
      },
      list: (did, type) => ok([...list(did, type)]),
      bar: (did, dids) => ok(dids.forEach((d) => list(did, "barred").add(d))),
      barred: (did) => ok([...list(did, "barred")]),
    },
    reader: {
      discoverInbox: (did) => {
        const reason = discoveryFailures.get(did);
        return Promise.resolve(
          reason === undefined
            ? { ok: true, space: `at:space/${did}/sh.unset.space.inbox/self` }
            : { ok: false, reason },
        );
      },
      read: async (viewer, space, repo, c, r) => {
        if (gone.has(viewer)) return { ok: false, reason: "unavailable" };
        const value = spaces.get(`${space} ${repo} ${c} ${r}`);
        return value === undefined
          ? { ok: false, reason: "not_found" }
          : { ok: true, value, cid: await recordCid(value) };
      },
      list: async (viewer, space, repo, c) => {
        if (gone.has(viewer)) return { ok: false, reason: "unavailable" };
        const records = await Promise.all(
          [...spaces]
            .filter(([k]) => k.startsWith(`${space} ${repo} ${c} `))
            .map(async ([k, value]) => ({ rkey: k.split(" ")[3] as string, value, cid: await recordCid(value) })),
        );
        return { ok: true, records };
      },
      writers: (viewer, space, limit, cursor) =>
        inPages([
          ...new Set([...spaces.keys()].filter((k) => k.startsWith(`${space} `)).map((k) => k.split(" ")[1] as Did)),
        ])(viewer, space, limit, cursor),
    },
    published: {
      list: (did, c) =>
        ok(
          [...repo.keys()]
            .filter((k) => k.startsWith(`${did} ${c} `))
            .map((k) => ({ rkey: k.split(" ")[2] as string })),
        ),
      put: (did, c, r, v) => ok(repo.set(`${did} ${c} ${r}`, v)),
      remove: (did, c, r) => ok(repo.delete(`${did} ${c} ${r}`)),
    },
    ended: endedInMemory(ahead),
    ...(ELSEWHERE.on ? { isElsewhere: () => Promise.resolve(true) } : {}),
    knownHere: (did) => Promise.resolve(localMembers.has(did)),
    hasProfile: (did) => Promise.resolve(profiles.get(did) ?? (localMembers.has(did) ? "yes" : "no")),
    active: (did) => Promise.resolve(!inactive.has(did)),
    tell: (to, reason, about) => {
      told.push(`${reason} ${about} -> ${to}`);
      return Promise.resolve();
    },
    untell: (to, reason, about, what) => {
      const line = `${reason} ${about} -> ${to}`;
      do {
        const at = told.indexOf(line);
        if (at >= 0) told.splice(at, 1);
      } while (what === "all" && told.includes(line));
      return Promise.resolve();
    },
    chat: (me, other, on) => {
      chat.push(`${me} ${on ? "ignores" : "unignores"} ${other}`);
      return Promise.resolve(chatKeeps);
    },
    pending: (did) => {
      pending.push(did);
      return Promise.resolve();
    },
    ahead: (did) => {
      ahead.add(did);
      return Promise.resolve(() => {
        ahead.delete(did);
        return Promise.resolve();
      });
    },
    portable,
    newKey: () => `k${key++}`,
    now: () => `2026-12-02T00:00:${String(clock++).padStart(2, "0")}Z`,
  };
  return {
    graph: createGraph(ports),
    list,
    own,
    repo,
    spaces,
    ports,
    told,
    chat,
    gone,
    inactive,
    earlier,
    refused,
    open,
    localMembers,
    profiles,
    discoveryFailures,
    pending,
    ahead,
  };
}

/** What members ended, for a test that needs no Postgres (libs/postgres/access-ended.ts is the real one). */
export function endedInMemory(ahead = new Set<Did>()): AccessEnded {
  const rows = new Map<string, Ended>();
  const versions = new Map<Did, string>();
  const keyOf = ({ actor, other, action }: Pick<Ended, "actor" | "other" | "action">) => `${actor} ${other} ${action}`;
  const admissions = new Map<string, LeftAdmission>();
  const versionsOf = (one: Did, other: Did) =>
    [one, other]
      .sort()
      .map((did) => versions.get(did))
      .join(" ");
  const holding = (did: Did): Closing[] => [
    ...[...rows.values()].filter((row) => row.actor === did || row.other === did),
    ...[...admissions.values()]
      .filter(({ stale, owner, person }) => stale && (owner === did || person === did))
      .map(({ owner, person, list }) => ({
        actor: owner,
        other: person,
        action: list.replace("sh.unset.space.", "admit_") as "admit_followers",
      })),
  ];
  return {
    of: (did) => Promise.resolve(holding(did)),
    between: (one, other) => Promise.resolve(holding(one).filter((row) => row.actor === other || row.other === other)),
    begin: ({ actions, records = {}, since, ...ask }) => {
      if (since !== undefined && since !== versionsOf(ask.actor, ask.other)) return Promise.resolve(null);
      for (const [key, each] of admissions)
        for (const action of actions) {
          const { own, theirs } = GIVES_UP[action];
          const [mine, others] = [
            each.owner === ask.actor && each.person === ask.other && own.includes(each.list),
            each.owner === ask.other && each.person === ask.actor && theirs.includes(each.list),
          ];
          if (mine || others) admissions.set(key, { ...each, stale: true });
        }
      const ended = actions.map((action): Ended => {
        const held = rows.get(keyOf({ ...ask, action }));
        const toTell = (records[action] ?? null) === null && held !== undefined && held.attempt === TO_TELL[action];
        return {
          ...ask,
          action,
          version: crypto.randomUUID(),
          state: "pending",
          attempt: toTell ? TO_TELL[action] : null,
          record: records[action] === null ? (held?.record ?? null) : records[action],
        };
      });
      for (const each of ended) rows.set(keyOf(each), each);
      versions.set(ask.actor, crypto.randomUUID());
      ahead.add(ask.actor);
      const finished = () => Promise.resolve(void ahead.delete(ask.actor));
      return Promise.resolve({ ended, kept: true, since: versionsOf(ask.actor, ask.other), finished });
    },
    versions: (one, other) => Promise.resolve(versionsOf(one, other)),
    admitting: ({ since, ...ask }) => {
      if (since !== versionsOf(ask.owner, ask.person)) return Promise.resolve(null);
      const key = `${ask.owner} ${ask.person} ${ask.list}`;
      const version = crypto.randomUUID();
      admissions.set(key, { ...ask, version, stale: false, againMs: null });
      return Promise.resolve({
        takenOff: () => {
          if (admissions.get(key)?.version === version) admissions.delete(key);
          return Promise.resolve();
        },
        stands: (settled) => {
          const held = admissions.get(key);
          const stands = held?.version === version && !held.stale;
          if (stands && settled) admissions.delete(key);
          return Promise.resolve(stands);
        },
      });
    },
    admissions: (owner) => Promise.resolve([...admissions.values()].filter((each) => each.owner === owner)),
    forget: ({ owner, person, list, version, stale }) => {
      const key = `${owner} ${person} ${list}`;
      const held = admissions.get(key);
      const same = held?.version === version && held.stale === stale;
      return Promise.resolve(same && admissions.delete(key));
    },
    update: (ended, now) => {
      const same = rows.get(keyOf(ended))?.version === ended.version;
      if (same) rows.set(keyOf(ended), { ...ended, ...now });
      return Promise.resolve(same);
    },
    tellLater: (ended) => {
      const held = rows.get(keyOf(ended));
      const noted = held?.state === "pending";
      if (noted) rows.set(keyOf(ended), { ...held, attempt: TO_TELL[ended.action] });
      return Promise.resolve(noted);
    },
    clear: (ended) => Promise.resolve(rows.get(keyOf(ended))?.version === ended.version && rows.delete(keyOf(ended))),
  };
}

/** `writers` and their names a page at a time, as a space host lists them. */
export const inPages =
  (writers: readonly Did[]): GraphPorts["reader"]["writers"] =>
  (_viewer, _space, limit, cursor) => {
    const from = Number(cursor ?? 0);
    const repos = writers.slice(from, from + limit);
    return Promise.resolve({
      ok: true,
      repos,
      ...(repos.length === 0 ? {} : { cursor: String(from + repos.length) }),
    });
  };

export const inboxOf = (did: Did) => `at:space/${did}/sh.unset.space.inbox/self`;

/** The deliveries of `did`'s that still have something to do: the others only say whose inbox holds a notice. */
export const underWay = (own: ReadonlyMap<string, unknown>, did: Did): readonly string[] =>
  [...own].flatMap(([key, value]) => (key.startsWith(`${did} ${DELIVERY} `) && isUnfinished(value) ? [key] : []));

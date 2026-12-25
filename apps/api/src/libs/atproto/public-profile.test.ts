// The public profile reader over the shared identity resolver and a fake network: an account that is not there is
// not_found, one that could not be asked for is not.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { NetGuardError } from "../egress/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { DEFAULT_STYLE } from "../../shared/documents/style.ts";
import type { AppviewIndex, Standing } from "../postgres/appview-index.ts";
import { didDocument, identityOver } from "./identity.fake.ts";
import { createPublicProfiles, namesIn } from "./public-profile.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

const DOC = didDocument(DID, "https://pds.test");

/** An index holding `records` by collection, for an account at `standing`. */
const indexOf = (records: Record<string, unknown>, standing: Standing): AppviewIndex => {
  const read: AppviewIndex["read"] = async (_did, collection) =>
    collection in records
      ? {
          state: "found",
          since: "3n3pfgfshrz2d",
          live: true,
          cid: "bafy",
          rev: "3n3pfgfshrz2d",
          value: records[collection],
        }
      : { state: "missing" };
  return {
    read,
    readAll: (did, collection, rkeys) => Promise.all(rkeys.map((rkey) => read(did, collection, rkey, true))),
    // Through `read` as it is then, so a test that says how a record reads says it here too.
    async open(did, rkey, collections) {
      return { standing, records: await Promise.all(collections.map((each) => this.read(did, each, rkey, true))) };
    },
    standing: async () => standing,
    people: async () => [],
  };
};

const profiles = (plc: () => Response) => {
  const fetch: Fetch = async () => plc();
  return createPublicProfiles({ fetch, identity: identityOver({ fetch }) });
};

describe("a DID the directory does not resolve", () => {
  test("unknown or tombstoned is not_found", async () => {
    for (const status of [404, 410]) {
      expect(await profiles(() => new Response("", { status })).read(DID)).toEqual({ ok: false, reason: "not_found" });
    }
  });

  test("an outage or a rate limit stays unavailable", async () => {
    for (const status of [429, 500, 503]) {
      expect(await profiles(() => new Response("", { status })).read(DID)).toEqual({
        ok: false,
        reason: "unavailable",
      });
    }
    const down = profiles(() => {
      throw new TypeError("network down");
    });
    expect(await down.read(DID)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("a member who deleted their unset.sh account", () => {
  const reader = (standing: Standing) => {
    const asked: string[] = [];
    const fetch: Fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      asked.push(url.host);
      return url.host === "plc.test" ? Response.json(DOC) : new Response("", { status: 500 });
    };
    const index = indexOf({}, standing);
    return {
      asked,
      profiles: createPublicProfiles({ fetch, identity: identityOver({ fetch }), index, covers: () => true }),
    };
  };

  test("has no page, and their PDS is not asked", async () => {
    const { asked, profiles } = reader("erased");
    const kept = reader("active");
    await kept.profiles.read(DID);
    expect(kept.asked).toContain("pds.test");
    expect(await profiles.read(DID)).toEqual({ ok: false, reason: "not_found" });
    expect(await profiles.read(DID, DID)).toEqual({ ok: false, reason: "not_found" });
    expect(await profiles.pageVisibility(DID)).toBeUndefined();
    expect(asked).not.toContain("pds.test");
  });

  test("is unavailable when the database cannot tell", async () => {
    const { profiles, asked } = reader("unavailable");
    expect(await profiles.read(DID)).toEqual({ ok: false, reason: "unavailable" });
    expect(await profiles.pageVisibility(DID)).toBeUndefined();
    expect(asked).not.toContain("pds.test");
  });
});

describe("an account its host does not serve", () => {
  const records = {
    "sh.unset.actor.profile": { displayName: "Ada" },
    "sh.unset.actor.page": { cards: [], visibility: "public" },
  };
  /** The PDS still serves every record; `says` is its getRepoStatus answer. */
  const reader = (index: AppviewIndex, says: () => Response = () => Response.json({ did: DID, active: true })) => {
    const asked: string[] = [];
    const fetch: Fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === "plc.test") return Response.json(DOC);
      const method = url.pathname.slice("/xrpc/".length);
      asked.push(method);
      if (method === "com.atproto.sync.getRepoStatus") return says();
      const collection = url.searchParams.get("collection") as keyof typeof records;
      return collection in records
        ? Response.json({ uri: `at://${DID}/${collection}/self`, value: records[collection] })
        : Response.json({ error: "RecordNotFound" }, { status: 400 });
    };
    return {
      asked,
      profiles: createPublicProfiles({ fetch, identity: identityOver({ fetch }), index, covers: () => true }),
    };
  };

  test("has no page and no level, and its PDS is not asked for its records", async () => {
    const { asked, profiles } = reader(indexOf(records, "inactive"));
    expect(await profiles.read(DID)).toEqual({ ok: false, reason: "not_found" });
    expect(await profiles.read(DID, "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did)).toMatchObject({ ok: false });
    expect(await profiles.pageVisibility(DID)).toBeUndefined();
    expect(asked).toEqual([]);
  });

  test("still shows its owner their own page, from their PDS", async () => {
    const { profiles } = reader(indexOf(records, "inactive"));
    expect(await profiles.read(DID, DID)).toMatchObject({ ok: true, profile: { displayName: "Ada" } });
  });

  test("is hidden when the status lands between the first check and a record's read", async () => {
    const index: AppviewIndex = {
      ...indexOf(records, "active"),
      read: async (_did, collection) =>
        collection === "sh.unset.actor.page"
          ? { state: "hidden" }
          : {
              state: "found",
              since: "3n3pfgfshrz2d",
              live: true,
              cid: "bafy",
              rev: "3n3pfgfshrz2d",
              value: records["sh.unset.actor.profile"],
            },
    };
    const { profiles } = reader(index);
    expect(await profiles.read(DID)).toEqual({ ok: false, reason: "not_found" });
    expect(await profiles.pageVisibility(DID)).toBeUndefined();
  });

  test("a record the index cannot answer for is not read from the PDS instead", async () => {
    const { asked, profiles } = reader({ ...indexOf({}, "active"), read: async () => ({ state: "unavailable" }) });
    expect(await profiles.read(DID)).toEqual({ ok: false, reason: "unavailable" });
    expect(await profiles.pageVisibility(DID)).toBeUndefined();
    expect(asked).toEqual([]);
  });

  test("is told from one it serves, and from one it does not answer about", async () => {
    const says = (answer: () => Response) => reader(indexOf({}, "unrecorded"), answer).profiles;
    const yes = says(() => Response.json({ did: DID, active: true }));
    expect(await yes.servedByHost(DID)).toBe("yes");
    expect(await yes.read(DID)).toMatchObject({ ok: true, hostSaid: "active" });
    const no = says(() => Response.json({ did: DID, active: false, status: "takendown" }));
    expect(await no.servedByHost(DID)).toBe("no");
    expect(await says(() => new Response("", { status: 503 })).servedByHost(DID)).toBe("unknown");
    // What the read did not ask it does not claim.
    expect(await reader(indexOf(records, "active")).profiles.read(DID)).not.toHaveProperty("hostSaid");
  });

  test("with no recorded status, is read from its PDS only once that says it is active", async () => {
    const active = reader(indexOf({}, "unrecorded"));
    expect(await active.profiles.read(DID)).toMatchObject({ ok: true, profile: { displayName: "Ada" } });
    expect(await active.profiles.pageVisibility(DID)).toBe("public");
    expect(active.asked.filter((method) => method === "com.atproto.sync.getRepoStatus")).toHaveLength(2);
    const down = () => new Response("", { status: 503 });
    const suspended = () => Response.json({ did: DID, active: false, status: "suspended" });
    const unknown = () => Response.json({ error: "RepoNotFound" }, { status: 400 });
    for (const [says, reason] of [
      [suspended, "not_found"],
      [unknown, "not_found"],
      [down, "unavailable"],
    ] as const) {
      const { asked, profiles } = reader(indexOf({}, "unrecorded"), says);
      expect(await profiles.read(DID)).toEqual({ ok: false, reason });
      expect(await profiles.pageVisibility(DID)).toBeUndefined();
      expect(asked).not.toContain("com.atproto.repo.getRecord");
    }
  });
});

describe("a page the index has and nobody has confirmed", () => {
  const SINCE = "3n3pfgfshrz2e";
  /** The PDS has a profile, `page`, and its repo at `rev`. */
  const reader = (page: unknown, rev: string | null) => {
    const fetch: Fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === "plc.test") return Response.json(DOC);
      if (url.pathname.endsWith("getLatestCommit"))
        return rev === null
          ? new Response("", { status: 503 })
          : Response.json({ cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi", rev });
      const collection = url.searchParams.get("collection");
      const value = collection === "sh.unset.actor.page" ? page : undefined;
      return value === undefined
        ? Response.json({ error: "RecordNotFound", message: "no record" }, { status: 400 })
        : Response.json({ uri: `at://${DID}/${collection}/self`, value });
    };
    const index: AppviewIndex = {
      ...indexOf({}, "active"),
      read: async (_did, collection) =>
        collection === "sh.unset.actor.profile"
          ? { state: "found", since: SINCE, live: true, cid: "bafy", rev: SINCE, value: { displayName: "Ada" } }
          : {
              state: "missing",
              ...(collection === "sh.unset.actor.page" ? { known: { newest: SINCE, reached: SINCE } } : {}),
            },
    };
    return createPublicProfiles({ fetch, identity: identityOver({ fetch }), index, covers: () => true });
  };
  const older = "3n3pfgfshrz2d";

  test.each([
    { has: "none", page: undefined },
    { has: "one for everyone", page: { cards: [], visibility: "public" } },
  ])("is not open by an older state of the PDS, which has $has", async ({ page }) => {
    for (const rev of [older, null]) {
      const profiles = reader(page, rev);
      expect(await profiles.read(DID)).toEqual({ ok: false, reason: "unavailable" });
      expect(await profiles.pageVisibility(DID)).toBeUndefined();
      expect(await profiles.shownLevel(DID, "")).toBeUndefined();
    }
  });

  test("is as the PDS has it once that is not behind, and to its owner always", async () => {
    expect(await reader(undefined, SINCE).read(DID)).toMatchObject({ ok: true, visibility: "public", noPage: true });
    const closed = { cards: [], visibility: "owner-only" };
    expect(await reader(closed, SINCE).pageVisibility(DID)).toBe("owner-only");
    expect(await reader(closed, older).read(DID, DID)).toMatchObject({ ok: true, visibility: "owner-only" });
  });
});

describe("the member's look", () => {
  /** The index holds `indexed`; the PDS answers each getRecord with `pds(collection)`. */
  const reader = (indexed: Record<string, unknown>, pds: (collection: string) => Response) => {
    const fetch: Fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === "plc.test") return Response.json(DOC);
      return pds(url.searchParams.get("collection") ?? "");
    };
    const index = indexOf(indexed, "active");
    return createPublicProfiles({ fetch, identity: identityOver({ fetch }), index, covers: () => true });
  };
  const page = { "sh.unset.actor.profile": { displayName: "Ada" }, "sh.unset.actor.page": { cards: [] } };
  const record = (value: unknown) =>
    Response.json({
      uri: `at://${DID}/sh.unset.actor.style/self`,
      cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
      value,
    });
  const missing = () => Response.json({ error: "RecordNotFound", message: "no record" }, { status: 400 });

  test("comes from the index first", async () => {
    const read = await reader({ ...page, "sh.unset.actor.style": { accent: "rose" } }, () => {
      throw new TypeError("the PDS is not asked");
    }).read(DID);
    expect(read).toMatchObject({ ok: true, style: { accent: "rose", typography: "default" } });
  });

  test("comes from the member's PDS when the index has not got it", async () => {
    const read = await reader(page, (collection) =>
      collection === "sh.unset.actor.style" ? record({ typography: "editorial" }) : missing(),
    ).read(DID);
    expect(read).toMatchObject({ ok: true, style: { accent: "default", typography: "editorial" } });
  });

  test("is the page's own when it carries one, and the page is asked for once", async () => {
    const asked: string[] = [];
    const own = { cards: [], style: { accent: "blue" } };
    const held = { "sh.unset.actor.profile": {}, "sh.unset.actor.style": { accent: "rose" } };
    const read = await reader(held, (collection) => {
      asked.push(collection);
      return collection === "sh.unset.actor.page"
        ? Response.json({ uri: `at://${DID}/${collection}/self`, value: own })
        : missing();
    }).read(DID);
    expect(read).toMatchObject({ ok: true, style: { accent: "blue", typography: "default" } });
    expect(asked.filter((collection) => collection === "sh.unset.actor.page")).toHaveLength(1);
  });

  test("is the default look when it cannot be read, and the page still answers", async () => {
    for (const pds of [() => new Response("", { status: 500 }), missing]) {
      const read = await reader(page, pds).read(DID);
      expect(read).toMatchObject({ ok: true, profile: { displayName: "Ada" }, style: DEFAULT_STYLE });
    }
  });
});

describe("an account without a profile", () => {
  const HANDLE = "ada.unset.sh";
  const PROFILE = { "sh.unset.actor.profile": { displayName: "Ada" } };
  const PAGE = { "sh.unset.actor.page": { cards: [], visibility: "public" } };
  const AVATAR = {
    $type: "blob",
    ref: { $link: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy" },
    mimeType: "image/webp",
    size: 10,
  };
  const reader = (
    records: Record<string, unknown>,
    standing: Standing = "active",
    pds?: (collection: string) => Response,
  ) => {
    const asked: string[] = [];
    const fetch: Fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === "plc.test") return Response.json(didDocument(DID, "https://pds.test", [HANDLE]));
      if (url.host !== "pds.test") return new Response("", { status: 404 });
      const collection = url.searchParams.get("collection") ?? "";
      asked.push(collection);
      return pds?.(collection) ?? Response.json({ error: "RecordNotFound", message: "no record" }, { status: 400 });
    };
    const identity = identityOver({ fetch, txt: async () => [`did=${DID}`] });
    const index = indexOf(records, standing);
    return { asked, profiles: createPublicProfiles({ fetch, identity, index, covers: () => true }) };
  };

  test("is no member's, with or without a page, and no profile is made up for it", async () => {
    const none = { ok: false, reason: "no_profile", did: DID, handle: HANDLE } as const;
    expect(await reader({}).profiles.read(DID)).toEqual(none);
    expect(await reader(PAGE).profiles.read(DID)).toEqual({ ...none, page: true });
  });

  test("is not told of while its server cannot be asked", async () => {
    const { profiles } = reader(PAGE, "active", () => new Response("", { status: 500 }));
    expect(await profiles.read(DID)).toEqual({ ok: false, reason: "unavailable" });
  });

  test.each([
    ["another type", { $type: "sh.unset.actor.page", displayName: "Ada", description: "Hi", avatar: AVATAR }, {}],
    ["fields of a wrong type", { $type: "sh.unset.actor.profile", displayName: ["Ada"], avatar: "x" }, {}],
    [
      "one field of a wrong type",
      { $type: "sh.unset.actor.profile", displayName: "Ada", description: 7 },
      { displayName: "Ada" },
    ],
    ["no type, and text over its limit", { displayName: "a".repeat(5000), description: "Hi" }, { description: "Hi" }],
    ["no type and no fields", {}, {}],
    ["no type, and an avatar", { avatar: AVATAR }, { avatar: AVATAR.ref.$link }],
  ])("is not one whose profile has %s: a member, without what cannot be used", async (_what, value, shown) => {
    const cid = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
    const live = (collection: string) =>
      collection === "sh.unset.actor.profile"
        ? Response.json({ uri: `at://${DID}/${collection}/self`, cid, value })
        : Response.json({ error: "RecordNotFound", message: "no record" }, { status: 400 });
    // From the index, and from the member's own server, which holds what the index refuses.
    for (const from of [reader({ "sh.unset.actor.profile": value }), reader({}, "active", live)]) {
      const read = await from.profiles.read(DID);
      expect(read.ok && read.profile).toEqual({ did: DID, handle: HANDLE, ...shown });
      expect(await from.profiles.displayName(DID)).toBe("displayName" in shown ? shown.displayName : undefined);
      expect(await from.profiles.hasProfile(DID)).toBe("yes");
    }
  });

  test("is told from one that nobody could look up", async () => {
    expect(await reader({}).profiles.hasProfile(DID)).toBe("no");
    expect(await reader(PAGE).profiles.hasProfile(DID)).toBe("no");
    for (const status of [429, 500, 503])
      expect(await reader({}, "active", () => new Response("", { status })).profiles.hasProfile(DID)).toBe("unknown");
    // Erased here, whatever its server still has; nothing is asked of one whose standing keeps it from being read.
    const said = { erased: "no", inactive: "unknown", unavailable: "unknown" } as const;
    for (const standing of ["erased", "inactive", "unavailable"] as const) {
      const { asked, profiles } = reader(PROFILE, standing);
      expect([await profiles.hasProfile(DID), asked]).toEqual([said[standing], []]);
    }
  });

  test("goes by its handle in chat and to plugins while it has a page, and by nothing without one", async () => {
    const names = async (records: Record<string, unknown>) => namesIn(await reader(records).profiles.read(DID));
    expect(await names({ ...PROFILE, ...PAGE })).toMatchObject({ displayName: "Ada", handle: HANDLE });
    expect(await names(PAGE)).toMatchObject({ handle: HANDLE });
    expect(await names({})).toBeUndefined();
  });

  test("is still found by its address, and none of its records are read for that", async () => {
    const { asked, profiles } = reader({});
    expect(await profiles.identity(HANDLE)).toEqual({ ok: true, did: DID, handle: HANDLE });
    expect(asked).toEqual([]);
  });

  test("an address says nothing of an account that was erased here or that its host does not serve", async () => {
    for (const standing of ["erased", "inactive"] as const) {
      const { profiles } = reader({ ...PROFILE, ...PAGE }, standing);
      expect(await profiles.identity(DID)).toEqual({ ok: false, reason: "not_found" });
    }
    const { profiles } = reader(PROFILE, "unavailable");
    expect(await profiles.identity(DID)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("the member's picture", () => {
  const blob = (link: string) => ({ $type: "blob", ref: { $link: link }, mimeType: "image/png", size: 10 });
  const generatedAvatar = { scheme: "ascii-framed-v1", circleDark: blob("bafkreicircle") };
  const read = (avatar: unknown) => {
    const fetch: Fetch = async (input) =>
      new URL(input instanceof Request ? input.url : String(input)).host === "plc.test"
        ? Response.json(DOC)
        : Response.json({ error: "RecordNotFound", message: "no record" }, { status: 400 });
    const records = {
      "sh.unset.actor.profile": { displayName: "Ada", generatedAvatar, avatar },
      "sh.unset.actor.page": { cards: [], visibility: "public" },
    };
    const index = indexOf(records, "active");
    return createPublicProfiles({ fetch, identity: identityOver({ fetch }), index, covers: () => true }).read(DID);
  };

  test("is named when they chose it, and not when it is a stored generated avatar", async () => {
    expect(await read(blob("bafkreichosen"))).toMatchObject({ ok: true, profile: { avatar: "bafkreichosen" } });
    const old = await read(blob("bafkreicircle"));
    expect(old).toMatchObject({ ok: true, profile: { displayName: "Ada" } });
    expect(old).not.toHaveProperty("profile.avatar");
  });
});

describe("a handle", () => {
  const HANDLE = "alice.unset.sh";
  /** Reads `actor`, whose document names HANDLE, with DNS answering `txt`. */
  const read = (actor: string, txt: () => Promise<readonly string[] | null>) => reader(txt).read(actor);
  const reader = (txt: () => Promise<readonly string[] | null>, now: () => number = Date.now) => {
    const fetch: Fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return url.host === "plc.test"
        ? Response.json(didDocument(DID, "https://pds.test", [HANDLE]))
        : new Response("", { status: 404 });
    };
    const page = { "sh.unset.actor.profile": { displayName: "Ada" }, "sh.unset.actor.page": { cards: [] } };
    const index = indexOf(page, "active");
    return createPublicProfiles({ fetch, identity: identityOver({ fetch, txt }, { now }), index, covers: () => true });
  };
  const silent = () => Promise.reject(new NetGuardError("egress.dns_timeout"));

  test("both sides agree on names the page", async () => {
    const found = await read(HANDLE, async () => [`did=${DID}`]);
    expect(found).toMatchObject({ ok: true, profile: { did: DID, handle: HANDLE } });
  });

  test("that leads elsewhere is shown as invalid, and one nobody could check is left out", async () => {
    const page = await read(DID, async () => ["did=did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"]);
    expect(page).toMatchObject({ ok: true, profile: { handle: "handle.invalid" } });
    const during = await read(DID, silent);
    expect(during).toMatchObject({ ok: true, profile: { displayName: "Ada" } });
    expect(during.ok && "handle" in during.profile).toBe(false);
  });

  test("that was checked before an outage is told apart from one that is", async () => {
    let clock = Date.now();
    let isDown = false;
    const profiles = reader(
      () => (isDown ? silent() : Promise.resolve([`did=${DID}`])),
      () => clock,
    );
    await profiles.read(DID);
    isDown = true;
    clock += 10 * 60_000;
    const during = await profiles.read(DID);
    expect(during).toMatchObject({ ok: true, profile: { lastHandle: HANDLE } });
    expect(during.ok && "handle" in during.profile).toBe(false);
  });

  test("that names nobody has no page, and during an outage the page is unavailable", async () => {
    expect(await read(HANDLE, async () => null)).toEqual({ ok: false, reason: "not_found" });
    expect(await read(HANDLE, silent)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("an account that moved from the servers the index hears of", () => {
  /** An account the index last heard of at `standing`, on a server it does not hear of now; undefined when nobody can tell. */
  const movedTo = (standing: Standing, pds: string | undefined) => {
    const told: boolean[] = [];
    const index = indexOf({ "sh.unset.actor.profile": { displayName: "Ada" } }, standing);
    let lookups = 0;
    const identity = identityOver({
      fetch: async () => Response.json(didDocument(DID, "https://owner.test", ["ada.unset.sh"])),
      txt: async () => [`did=${DID}`],
    });
    const profiles = createPublicProfiles({
      fetch: async () => new Response("", { status: 503 }),
      identity: {
        resolve: identity.resolve,
        pdsOf: async () => {
          lookups += 1;
          if (pds === undefined) throw new Error("the directory is away");
          return new URL(pds);
        },
      },
      index: {
        ...index,
        standing: async (_did, covered) => {
          told.push(covered);
          return standing === "active" && !covered ? "unrecorded" : standing;
        },
      },
      covers: () => false,
    });
    return { profiles, told, lookups: () => lookups };
  };

  test.each(["https://owner.test", undefined])(
    "has no profile once erased here, whatever its server (%s), which nobody is asked for",
    async (pds) => {
      const { profiles, lookups } = movedTo("erased", pds);
      expect(await profiles.hasProfile(DID)).toBe("no");
      expect(await profiles.identity(DID)).toEqual({ ok: false, reason: "not_found" });
      expect(lookups()).toBe(0);
    },
  );

  test("may or may not have a profile while nobody can tell where it is, whatever was heard last", async () => {
    expect(await movedTo("active", undefined).profiles.hasProfile(DID)).toBe("unknown");
  });

  test("is named by its identity as one never heard of, without a second question for its server", async () => {
    const { profiles, told, lookups } = movedTo("active", undefined);
    expect(await profiles.identity(DID)).toMatchObject({ ok: true, did: DID });
    expect(told.at(-1)).toBe(false);
    expect(lookups()).toBe(0);
  });
});

describe("a member's display name alone", () => {
  const NAMED = {
    "sh.unset.actor.profile": { displayName: " Ada " },
    "sh.unset.actor.page": { visibility: "only-me" },
  };
  const asked = async (standing: Standing, records: Record<string, unknown> = NAMED) => {
    const reads: string[] = [];
    const index = indexOf(records, standing);
    const read: AppviewIndex["read"] = (did, collection, rkey) => {
      reads.push(collection);
      return index.read(did, collection, rkey, true);
    };
    const pds: string[] = [];
    const made = createPublicProfiles({
      fetch: async (input: unknown) => {
        pds.push(String(input));
        return Response.json({ error: "RecordNotFound" }, { status: 400 });
      },
      identity: {
        resolve: () => Promise.reject(new Error("not asked for")),
        pdsOf: async () => new URL("https://pds.test"),
      },
      index: { ...index, read },
      covers: () => true,
      narrowings: { of: () => Promise.reject(new Error("not asked for")) },
    });
    return { name: await made.displayName(DID), reads, pds };
  };

  test("takes the profile record and nothing else of the page", async () => {
    expect(await asked("active")).toEqual({ name: "Ada", reads: ["sh.unset.actor.profile"], pds: [] });
  });

  test.each(["erased", "inactive", "unavailable"] as const)(
    "is not told of an account that is %s",
    async (standing) => {
      expect(await asked(standing)).toEqual({ name: undefined, reads: [], pds: [] });
    },
  );

  test("is none when there is none", async () => {
    expect((await asked("active", { "sh.unset.actor.profile": { displayName: "  " } })).name).toBeUndefined();
    expect((await asked("active", {})).name).toBeUndefined();
  });
});

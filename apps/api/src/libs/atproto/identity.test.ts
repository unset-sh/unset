// The shared identity resolver through the real egress guard, against a PLC directory, `.well-known` hosts and a DNS
// server of our own on loopback: what a handle, a DID and a PDS address answer as they change, end or go silent.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type Did, IdentityError, parseDid } from "../../shared/identity/index.ts";
import { dnsServer, type Reply } from "../egress/dns.fake.ts";
import { type FakeServer, httpsServer, testCertificate } from "../egress/remote.fake.ts";
import { createNetGuardWith } from "../egress/request.ts";
import { createIdentity, type IdentityOptions } from "./identity.ts";
import { didDocument } from "./identity.fake.ts";
import { createIdentityNetwork } from "./identity-network.ts";

const plcDid = (letter: string) => parseDid(`did:plc:${letter.repeat(24)}`) as Did;
const [ALICE, BOB] = [plcDid("a"), plcDid("b")];
const ALICE_HANDLE = "alice.unset.ac";
const PDS = "https://pds.unset.ac";
const MINUTE = 60_000;

type Answer = { status: number; body?: string } | "silent";
const json = (value: unknown): Answer => ({ status: 200, body: JSON.stringify(value) });

const tls = testCertificate(["*.unset.ac", "alice.net", "web.unset.ac"]);
let server: FakeServer;
let dns: Awaited<ReturnType<typeof dnsServer>>;
/** DID documents, by DID; an unlisted one is a 404. */
let plc: Map<string, Answer>;
/** What each host's `.well-known/atproto-did` says; an unlisted one is a 404. */
let wellKnown: Map<string, Answer>;
/** TXT records of `_atproto.<handle>`, by handle; an unlisted one has none. */
let txt: Map<string, Reply>;
/** Hosts with no address. */
let gone: Set<string>;
/** Hosts whose public name leads into a private network. */
let inside: Set<string>;
/** Each request that reached a server, as `host path`, and each name DNS was asked for, in order. */
let asked: string[];
let clock: number;
/** Holds every answer of the servers until it resolves. */
let held: Promise<void>;

beforeAll(async () => {
  server = await httpsServer(tls, (req, res) => {
    const [host, path] = [req.headers.host ?? "", decodeURIComponent(req.url ?? "")];
    asked.push(`${host} ${path}`);
    const answer =
      host === "plc.directory"
        ? plc.get(path.slice(1))
        : path === "/.well-known/did.json"
          ? plc.get(`did:web:${host}`)
          : wellKnown.get(host);
    if (answer === "silent") return;
    const type = path.startsWith("/.well-known/atproto-did") ? "text/plain" : "application/did+ld+json";
    void held.then(() => res.writeHead(answer?.status ?? 404, { "content-type": type }).end(answer?.body ?? ""));
  });
  dns = await dnsServer(({ name, family }) => {
    if (family !== "TXT") return gone.has(name) ? "NXDOMAIN" : [inside.has(name) ? "10.0.0.5" : "93.184.215.14"];
    asked.push(name);
    return txt.get(name.replace("_atproto.", "")) ?? "NXDOMAIN";
  });
});
afterAll(async () => {
  await server.close();
  await dns.close();
});
beforeEach(() => {
  plc = new Map([[ALICE, json(didDocument(ALICE, PDS, [ALICE_HANDLE]))]]);
  wellKnown = new Map();
  txt = new Map([[ALICE_HANDLE, { texts: [`did=${ALICE}`] }]]);
  gone = new Set();
  inside = new Set();
  asked = [];
  clock = 0;
  held = Promise.resolve();
});

function identity(options: Partial<IdentityOptions> = {}) {
  const guard = createNetGuardWith(
    { internalHosts: [], allowLoopback: false, commit: "test", ca: tls.cert },
    { ...dns.seam, port: server.port, dial: () => "127.0.0.1" },
  );
  const plcUrl = new URL("https://plc.directory");
  return createIdentity({
    network: createIdentityNetwork({ guard, plcUrl, httpTimeoutMs: 300, dnsTimeoutMs: 300, ...dns.seam }),
    plcUrl,
    ttlMs: 5 * MINUTE,
    absentTtlMs: MINUTE,
    max: 100,
    isMember: () => Promise.resolve(false),
    now: () => clock,
    ...options,
  });
}

/** How a lookup ended: "found", or why there is no answer. */
const outcome = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "found",
    (error: unknown) => (error instanceof IdentityError ? error.kind : `other: ${String(error)}`),
  );
const verified = (handle: string) => ({ status: "verified", handle }) as unknown;
const lastKnown = (handle: string) => ({ status: "last_known", handle }) as unknown;
const names = (did: string, ...handles: string[]) => json(didDocument(did, PDS, handles));

describe("unset's own DID", () => {
  test("is no account, whatever its document names, and is not asked for", async () => {
    expect((await identity().resolve(ALICE)).did).toBe(ALICE);
    asked = [];
    const resolver = identity({ ownDid: ALICE });
    expect(await outcome(resolver.resolve(ALICE))).toBe("not_found");
    expect(await outcome(resolver.oauth.resolve(ALICE))).toBe("not_found");
    expect(await outcome(resolver.oauth.resolve(ALICE, { noCache: true }))).toBe("not_found");
    expect(await outcome(resolver.pdsOf(ALICE))).toBe("not_found");
    expect(await resolver.handleOf(ALICE)).toEqual({ status: "invalid" });
    expect(asked).toEqual([]);
    expect(await outcome(resolver.resolve(ALICE_HANDLE))).toBe("not_found");
    expect(await outcome(resolver.oauth.resolve(ALICE_HANDLE))).toBe("not_found");
  });
});

describe("a handle", () => {
  test("counts when it names the account and the account names it", async () => {
    const found = await identity().resolve(ALICE_HANDLE);
    expect<unknown>(found).toEqual({ did: ALICE, handle: verified(ALICE_HANDLE), pds: new URL(PDS) });
    expect<unknown>(await identity().handleOf(ALICE)).toEqual(verified(ALICE_HANDLE));
  });

  test("is taken as a person types it, and as a document writes it", async () => {
    plc.set(ALICE, names(ALICE, "Alice.UNSET.ac"));
    expect((await identity().resolve(" @ALICE.unset.ac ")).did).toBe(ALICE);
  });

  test("of an account that does not name it is refused both ways", async () => {
    plc.set(ALICE, names(ALICE, "other.unset.ac"));
    const resolver = identity();
    expect(await outcome(resolver.resolve(ALICE_HANDLE))).toBe("unverified");
    expect(await resolver.handleOf(ALICE)).toEqual({ status: "invalid" });
  });

  test("named by an account it does not lead to is not shown", async () => {
    plc.set(BOB, names(BOB, ALICE_HANDLE));
    expect(await identity().handleOf(BOB)).toEqual({ status: "invalid" });
  });

  test("is the first valid one the document lists, whatever comes after or fails", async () => {
    txt.set("second.unset.ac", { texts: [`did=${ALICE}`] });
    plc.set(ALICE, names(ALICE, "first.unset.ac", "second.unset.ac"));
    expect(await identity().handleOf(ALICE)).toEqual({ status: "invalid" });
    plc.set(ALICE, names(ALICE, "alice.unset.ac/profile", "@alice.unset.ac", "second.unset.ac"));
    expect<unknown>(await identity().handleOf(ALICE)).toEqual(verified("second.unset.ac"));
  });

  test("on a reserved name is refused with nothing sent for it", async () => {
    for (const handle of ["alice.test", "alice.example", "alice.local", "alice.arpa", "alice.onion"]) {
      expect(await outcome(identity().resolve(handle)), handle).toBe("not_found");
    }
    expect(asked).toEqual([]);
    // As the first claim it fails that claim, and the next one does not stand in for it.
    plc.set(ALICE, names(ALICE, "alice.local", ALICE_HANDLE));
    expect(await identity().handleOf(ALICE)).toEqual({ status: "invalid" });
    expect(asked).toEqual([`plc.directory /${ALICE}`]);
  });

  test("resolves over HTTPS when DNS has no record, and DNS wins when both answer", async () => {
    txt.clear();
    wellKnown.set(ALICE_HANDLE, { status: 200, body: `${ALICE}\n` });
    expect((await identity().resolve(ALICE_HANDLE)).did).toBe(ALICE);
    wellKnown.set(ALICE_HANDLE, { status: 200, body: BOB });
    txt.set(ALICE_HANDLE, { texts: ["v=spf1", `did=${ALICE}`, `did=${ALICE}`, "did=nonsense"] });
    expect((await identity().resolve(ALICE_HANDLE)).did).toBe(ALICE);
  });

  test("over HTTPS still answers while DNS does not", async () => {
    txt.set(ALICE_HANDLE, "SERVFAIL");
    wellKnown.set(ALICE_HANDLE, { status: 200, body: ALICE });
    expect((await identity().resolve(ALICE_HANDLE)).did).toBe(ALICE);
  });

  test("DNS gives to two accounts names neither", async () => {
    txt.set(ALICE_HANDLE, { texts: [`did=${ALICE}`, `did=${BOB}`] });
    wellKnown.set(ALICE_HANDLE, { status: 200, body: ALICE });
    expect(await outcome(identity().resolve(ALICE_HANDLE))).toBe("unavailable");
  });

  test("too long for a DNS name is asked for over HTTPS alone", async () => {
    const long = `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(55)}.unset.ac`;
    expect(await outcome(identity().resolve(long))).not.toBe("found");
    expect(asked.filter((each) => each.startsWith("_atproto."))).toEqual([]);
  });

  test("whose host answers with a page and no DID names nobody", async () => {
    txt.clear();
    for (const body of ["<!doctype html>", "", `${ALICE} trailing`, "x".repeat(70_000)]) {
      wellKnown.set(ALICE_HANDLE, { status: 200, body });
      expect(await outcome(identity().resolve(ALICE_HANDLE)), body.slice(0, 20)).toBe("not_found");
    }
  });
});

describe("not there and could not be asked", () => {
  test("are told apart for a handle", async () => {
    txt.clear();
    expect(await outcome(identity().resolve(ALICE_HANDLE))).toBe("not_found");
    for (const failure of ["SERVFAIL", "REFUSED", "silent"] as const) {
      txt.set(ALICE_HANDLE, failure);
      expect(await outcome(identity().resolve(ALICE_HANDLE)), failure).toBe("unavailable");
      expect(await identity().handleOf(ALICE), failure).toEqual({ status: "unavailable" });
    }
    txt.clear();
    for (const answer of [{ status: 503 }, { status: 429 }, "silent"] as const) {
      wellKnown.set(ALICE_HANDLE, answer);
      expect(await outcome(identity().resolve(ALICE_HANDLE)), JSON.stringify(answer)).toBe("unavailable");
    }
  });

  test("are told apart for a did:plc", async () => {
    const cases: [Answer, string][] = [
      [{ status: 404 }, "not_found"],
      [{ status: 410 }, "not_found"],
      [{ status: 429 }, "unavailable"],
      [{ status: 503 }, "unavailable"],
      ["silent", "unavailable"],
      [{ status: 400 }, "invalid_doc"],
      [{ status: 302 }, "invalid_doc"],
      [{ status: 200, body: "{" }, "invalid_doc"],
      [json([]), "invalid_doc"],
      [names(BOB, ALICE_HANDLE), "invalid_doc"],
      [json({ ...didDocument(ALICE, PDS), padding: "x".repeat(70_000) }), "invalid_doc"],
      [{ status: 200, body: `{"id":"${ALICE}","deep":${"[".repeat(5_000)}${"]".repeat(5_000)}}` }, "invalid_doc"],
    ];
    for (const [answer, kind] of cases) {
      plc.set(ALICE, answer);
      expect(await outcome(identity().pdsOf(ALICE)), JSON.stringify(answer).slice(0, 60)).toBe(kind);
    }
  });

  test("are told apart for a did:web, whose host may only be moving", async () => {
    const web = parseDid("did:web:web.unset.ac") as Did;
    expect(await outcome(identity().pdsOf(web))).toBe("not_found");
    gone.add("web.unset.ac");
    expect(await outcome(identity().pdsOf(web))).toBe("unavailable");
    gone.clear();
    plc.set(web, json(didDocument(web, PDS)));
    expect(await identity().pdsOf(web)).toEqual(new URL(PDS));
  });

  test("a DID that is none, or on a reserved name, is refused with nothing sent", async () => {
    for (const did of ["did:web:localhost", "did:web:alice.test", "did:key:zQ3sh", "nonsense"]) {
      expect(await outcome(identity().pdsOf(did as Did)), did).toBe("invalid_doc");
    }
    expect(asked).toEqual([]);
  });

  test("an outage is not remembered, and a refusal is for a minute", async () => {
    const resolver = identity();
    plc.set(ALICE, { status: 503 });
    expect(await outcome(resolver.resolve(ALICE))).toBe("unavailable");
    plc.delete(ALICE);
    expect(await outcome(resolver.resolve(ALICE))).toBe("not_found");
    plc.set(ALICE, names(ALICE, ALICE_HANDLE));
    clock += MINUTE - 1;
    expect(await outcome(resolver.resolve(ALICE))).toBe("not_found");
    clock += 1;
    expect(await outcome(resolver.resolve(ALICE))).toBe("found");
  });

  test("a handle that could not be asked for works as soon as it can", async () => {
    const resolver = identity();
    txt.set(ALICE_HANDLE, "SERVFAIL");
    expect(await outcome(resolver.resolve(ALICE_HANDLE))).toBe("unavailable");
    txt.set(ALICE_HANDLE, { texts: [`did=${ALICE}`] });
    expect(await outcome(resolver.resolve(ALICE_HANDLE))).toBe("found");
  });
});

describe("a name that leads into a private network", () => {
  test("is never asked, for a handle or a did:web", async () => {
    const web = parseDid("did:web:web.unset.ac") as Did;
    txt.clear();
    wellKnown.set(ALICE_HANDLE, { status: 200, body: ALICE });
    plc.set(web, json(didDocument(web, PDS)));
    inside.add(ALICE_HANDLE).add("web.unset.ac");
    expect(await outcome(identity().resolve(ALICE_HANDLE))).toBe("not_found");
    expect(await outcome(identity().pdsOf(web))).toBe("invalid_doc");
    expect(asked).toEqual([`_atproto.${ALICE_HANDLE}`]);
  });
});

describe("a change", () => {
  test("of handle works at the new one at once, and ends the old one within five minutes", async () => {
    const resolver = identity();
    await resolver.resolve(ALICE_HANDLE);
    plc.set(ALICE, names(ALICE, "alice.net"));
    txt = new Map([["alice.net", { texts: [`did=${ALICE}`] }]]);
    expect<unknown>(await resolver.resolve("alice.net")).toMatchObject({ did: ALICE, handle: verified("alice.net") });
    expect<unknown>(await resolver.handleOf(ALICE)).toEqual(verified("alice.net"));
    clock += 5 * MINUTE;
    expect(await outcome(resolver.resolve(ALICE_HANDLE))).toBe("not_found");
  });

  test("of a handle's owner leads to the new owner within five minutes, and never names the former one", async () => {
    const resolver = identity();
    await resolver.resolve(ALICE_HANDLE);
    txt.set(ALICE_HANDLE, { texts: [`did=${BOB}`] });
    plc.set(BOB, names(BOB, ALICE_HANDLE));
    clock += 5 * MINUTE;
    expect((await resolver.resolve(ALICE_HANDLE)).did).toBe(BOB);
    expect(await resolver.handleOf(ALICE)).toEqual({ status: "invalid" });
    // An outage of the former owner's document does not give the name back.
    clock += 5 * MINUTE;
    plc.set(ALICE, { status: 503 });
    expect(await resolver.handleOf(ALICE)).toEqual({ status: "unavailable" });
  });

  test("of PDS is followed within five minutes, and at once by whoever asks afresh", async () => {
    const resolver = identity();
    const moved = "https://new.unset.ac";
    await resolver.pdsOf(ALICE);
    plc.set(ALICE, json(didDocument(ALICE, moved, [ALICE_HANDLE])));
    clock += 5 * MINUTE - 1;
    expect(await resolver.pdsOf(ALICE)).toEqual(new URL(PDS));
    expect(await resolver.pdsOf(ALICE, { noCache: true })).toEqual(new URL(moved));
    expect(await resolver.pdsOf(ALICE)).toEqual(new URL(moved));
    plc.set(ALICE, json(didDocument(ALICE, PDS)));
    clock += 5 * MINUTE;
    expect(await resolver.pdsOf(ALICE)).toEqual(new URL(PDS));
  });

  test("to a tombstone ends the account within five minutes, and an outage does not bring it back", async () => {
    const resolver = identity();
    await resolver.resolve(ALICE_HANDLE);
    plc.set(ALICE, { status: 410 });
    clock += 5 * MINUTE;
    expect(await outcome(resolver.resolve(ALICE_HANDLE))).toBe("not_found");
    expect(await resolver.handleOf(ALICE)).toEqual({ status: "invalid" });
    clock += MINUTE;
    plc.set(ALICE, { status: 503 });
    expect(await resolver.handleOf(ALICE)).toEqual({ status: "unavailable" });
  });

  test("is seen at once after the account was forgotten", async () => {
    const resolver = identity();
    await resolver.handleOf(ALICE);
    plc.set(ALICE, names(ALICE, "alice.net"));
    txt.set("alice.net", { texts: [`did=${ALICE}`] });
    resolver.forget(ALICE);
    expect<unknown>(await resolver.handleOf(ALICE)).toEqual(verified("alice.net"));
  });
});

describe("an outage", () => {
  test("keeps the name an account was last verified under for an hour, and proves nothing with it", async () => {
    const resolver = identity();
    await resolver.handleOf(ALICE);
    txt.set(ALICE_HANDLE, "SERVFAIL");
    clock += 59 * MINUTE;
    // Under a status of its own: only what a page shows may take it.
    expect<unknown>(await resolver.handleOf(ALICE)).toEqual(lastKnown(ALICE_HANDLE));
    expect<unknown>((await resolver.resolve(ALICE)).handle).toEqual(lastKnown(ALICE_HANDLE));
    expect(await outcome(resolver.resolve(ALICE_HANDLE))).toBe("unavailable");
    expect(await outcome(resolver.oauth.resolve(ALICE_HANDLE))).toBe("unavailable");
    clock += 61 * MINUTE;
    expect(await resolver.handleOf(ALICE)).toEqual({ status: "unavailable" });
  });

  test("of the directory keeps the name too, and the account itself is unavailable", async () => {
    const resolver = identity();
    await resolver.handleOf(ALICE);
    plc.set(ALICE, "silent");
    clock += 5 * MINUTE;
    expect<unknown>(await resolver.handleOf(ALICE)).toEqual(lastKnown(ALICE_HANDLE));
    expect(await outcome(resolver.pdsOf(ALICE))).toBe("unavailable");
  });

  test("asks once for everyone waiting, and again for whoever comes later", async () => {
    plc.set(ALICE, { status: 503 });
    const resolver = identity();
    const wave = await Promise.all(Array.from({ length: 50 }, () => outcome(resolver.pdsOf(ALICE))));
    expect(new Set(wave)).toEqual(new Set(["unavailable"]));
    expect(asked).toHaveLength(1);
    await outcome(resolver.pdsOf(ALICE));
    expect(asked).toHaveLength(2);
  });
});

describe("one question", () => {
  const directory = () => asked.filter((each) => each.startsWith("plc.directory"));

  test("asks a directory that is down once for each account, however many handles are asked for", async () => {
    const accounts = [..."cdefghijklmnopqrstuv"].map((letter) => ({
      did: plcDid(letter),
      handle: `${letter}.unset.ac`,
    }));
    for (const { did, handle } of accounts) {
      txt.set(handle, { texts: [`did=${did}`] });
      plc.set(did, { status: 503 });
    }
    const resolver = identity();
    const all = await Promise.all(accounts.map(({ handle }) => outcome(resolver.resolve(handle))));
    expect(new Set(all)).toEqual(new Set(["unavailable"]));
    expect(directory().toSorted()).toEqual(accounts.map(({ did }) => `plc.directory /${did}`));
  });

  test("asks DNS and the directory once each when it must be fresh", async () => {
    await identity().oauth.resolve(ALICE_HANDLE, { noCache: true });
    expect(asked).toEqual([`_atproto.${ALICE_HANDLE}`, `plc.directory /${ALICE}`]);
  });
});

describe("where an account was last seen", () => {
  test("is told without asking, and only while it is fresh", async () => {
    const resolver = identity();
    expect(resolver.knownPds(ALICE)).toBeUndefined();
    await resolver.pdsOf(ALICE);
    asked = [];
    expect(resolver.knownPds(ALICE)).toEqual(new URL(PDS));
    clock += 5 * MINUTE;
    expect(resolver.knownPds(ALICE)).toBeUndefined();
    expect(asked).toEqual([]);
  });
});

describe("many callers for one identity", () => {
  test("cause one lookup of each kind", async () => {
    const resolver = identity();
    const found = await Promise.all([
      ...Array.from({ length: 50 }, () => resolver.resolve(ALICE_HANDLE)),
      ...Array.from({ length: 50 }, () => resolver.resolve(ALICE)),
    ]);
    expect(new Set(found.map(({ did }) => did))).toEqual(new Set([ALICE]));
    expect(asked.filter((each) => each.startsWith("plc.directory"))).toHaveLength(1);
    expect(asked.filter((each) => each.startsWith("_atproto."))).toHaveLength(1);
  });

  test("one that leaves does not end it for the others", async () => {
    let release = () => {};
    held = new Promise((resolve) => (release = resolve));
    const resolver = identity();
    const leaving = new AbortController();
    const first = outcome(resolver.pdsOf(ALICE, { signal: leaving.signal }));
    const second = resolver.pdsOf(ALICE);
    leaving.abort();
    expect(await first).toBe("unavailable");
    release();
    expect(await second).toEqual(new URL(PDS));
    expect(asked).toHaveLength(1);
  });

  test("one that had left already sends nothing", async () => {
    const resolver = identity();
    expect(await outcome(resolver.pdsOf(BOB, { signal: AbortSignal.abort() }))).toBe("unavailable");
    // A request for BOB would have been sent, and seen, before this one.
    await resolver.pdsOf(ALICE);
    expect(asked).toEqual([`plc.directory /${ALICE}`]);
  });
});

describe("the memory", () => {
  /** Whether `work` was answered without asking anyone. */
  const isRemembered = async (work: () => Promise<unknown>): Promise<boolean> => {
    asked = [];
    await work();
    return asked.length === 0;
  };
  const letters = [..."cdefghij"];

  test("drops the least recently used account past its size", async () => {
    const resolver = identity({ max: 2 });
    const [c, d] = [plcDid("c"), plcDid("d")];
    for (const did of [ALICE, c, d]) plc.set(did, json(didDocument(did, PDS)));
    await resolver.pdsOf(ALICE);
    await resolver.pdsOf(c);
    await resolver.pdsOf(ALICE);
    await resolver.pdsOf(d);
    expect(await isRemembered(() => resolver.pdsOf(ALICE))).toBe(true);
    expect(await isRemembered(() => resolver.pdsOf(c))).toBe(false);
  });

  test("keeps members whatever accounts and handles strangers have looked up", async () => {
    const resolver = identity({ max: 2, isMember: (did) => Promise.resolve(did === ALICE) });
    await resolver.resolve(ALICE_HANDLE);
    for (const letter of letters) {
      const did = plcDid(letter);
      plc.set(did, names(did, `${letter}.unset.ac`));
      txt.set(`${letter}.unset.ac`, { texts: [`did=${did}`] });
      await resolver.resolve(`${letter}.unset.ac`);
      await outcome(resolver.resolve(`missing-${letter}.unset.ac`));
    }
    expect(await isRemembered(() => resolver.resolve(ALICE_HANDLE))).toBe(true);
    expect(await isRemembered(() => resolver.resolve("c.unset.ac"))).toBe(false);
  });

  test("keeps members whatever handles someone points at one of them", async () => {
    const members = new Set([ALICE, BOB]);
    const resolver = identity({ max: 2, isMember: (did) => Promise.resolve(members.has(did)) });
    plc.set(BOB, names(BOB, "bob.unset.ac"));
    txt.set("bob.unset.ac", { texts: [`did=${BOB}`] });
    await resolver.resolve("bob.unset.ac");
    for (const letter of letters) {
      txt.set(`${letter}.unset.ac`, { texts: [`did=${ALICE}`] });
      expect(await outcome(resolver.resolve(`${letter}.unset.ac`))).toBe("unverified");
    }
    expect(await isRemembered(() => resolver.resolve("bob.unset.ac"))).toBe(true);
  });

  test("works without knowing who is a member", async () => {
    const resolver = identity({ isMember: () => Promise.reject(new Error("the database is down")) });
    await resolver.resolve(ALICE_HANDLE);
    expect(await isRemembered(() => resolver.resolve(ALICE_HANDLE))).toBe(true);
  });
});

describe("the PDS address in a document", () => {
  const withService = (service: unknown) => json({ ...didDocument(ALICE, PDS, [ALICE_HANDLE]), service });
  const entry = (serviceEndpoint: unknown, more: object = {}) => ({
    id: "#atproto_pds",
    type: "AtprotoPersonalDataServer",
    serviceEndpoint,
    ...more,
  });

  test("is a bare public https origin, or none, for reading and for sign-in alike", async () => {
    const refused = [
      "http://pds.unset.ac",
      "https://pds.unset.ac/xrpc",
      "https://pds.unset.ac/?x=1",
      "https://pds.unset.ac?",
      "https://pds.unset.ac#f",
      "https://user:secret@pds.unset.ac",
      "https://pds.unset.ac:8443",
      "https://127.0.0.1",
      "https://10.0.0.1",
      "https://[::1]",
      "https://169.254.169.254",
      "https://93.184.215.14",
      "https://localhost",
      "https://postgres",
      "https://pds.internal",
      "https://pds.local",
      "https://pds.example",
      "https://pds.test",
      "https://pds.onion",
      "https://1.0.0.127.in-addr.arpa",
      "wss://pds.unset.ac",
    ];
    for (const endpoint of refused) {
      plc.set(ALICE, withService([entry(endpoint)]));
      const resolver = identity();
      expect(await outcome(resolver.pdsOf(ALICE)), endpoint).toBe("invalid_doc");
      expect((await resolver.resolve(ALICE)).pds, endpoint).toBeNull();
      expect(await outcome(resolver.oauth.resolve(ALICE)), endpoint).toBe("invalid_doc");
      expect(await outcome(resolver.oauth.resolve(ALICE, { noCache: true })), endpoint).toBe("invalid_doc");
    }
    for (const endpoint of ["https://pds.unset.ac", "https://pds.unset.ac/", "https://PDS.unset.ac:443"]) {
      plc.set(ALICE, withService([entry(endpoint)]));
      expect(await identity().pdsOf(ALICE), endpoint).toEqual(new URL(PDS));
    }
  });

  test("may be on a name of our own stack", async () => {
    plc.set(ALICE, withService([entry("https://pds.internal")]));
    expect(await identity({ internalHosts: ["pds.internal"] }).pdsOf(ALICE)).toEqual(new URL("https://pds.internal"));
  });

  test("is the first matching service's, which no later one stands in for", async () => {
    plc.set(ALICE, withService([entry("http://pds.unset.ac"), entry(PDS, { id: `${ALICE}#atproto_pds` })]));
    expect(await outcome(identity().pdsOf(ALICE))).toBe("invalid_doc");
    // Not a URL at all: the document is refused whole.
    for (const other of [entry("not a url"), entry(PDS, { type: "Other" }), entry(PDS, { id: `${BOB}#atproto_pds` })]) {
      plc.set(ALICE, withService([other]));
      expect(await outcome(identity().pdsOf(ALICE))).toBe("invalid_doc");
    }
    plc.set(ALICE, withService([entry(PDS, { id: `${ALICE}#atproto_pds` })]));
    expect(await identity().pdsOf(ALICE)).toEqual(new URL(PDS));
  });
});

describe("for the OAuth client", () => {
  test("a sign-in may start from memory, and a token is checked against a fresh document", async () => {
    const resolver = identity();
    await resolver.resolve(ALICE_HANDLE);
    asked = [];
    expect(await resolver.oauth.resolve(ALICE_HANDLE)).toMatchObject({ did: ALICE, handle: ALICE_HANDLE });
    expect(asked).toEqual([]);
    expect(await resolver.oauth.resolve(ALICE, { noCache: true })).toMatchObject({ did: ALICE });
    expect(asked).toEqual([`plc.directory /${ALICE}`]);
  });

  test("a handle its account does not name starts no sign-in", async () => {
    plc.set(ALICE, names(ALICE, "other.unset.ac"));
    expect(await outcome(identity().oauth.resolve(ALICE_HANDLE))).toBe("unverified");
  });

  test("an account whose handle cannot be asked for still signs in by its DID, unnamed", async () => {
    txt.set(ALICE_HANDLE, "SERVFAIL");
    expect(await identity().oauth.resolve(ALICE)).toMatchObject({ did: ALICE, handle: "handle.invalid" });
  });
});

describe("an error nothing expects", () => {
  test("reads as unavailable and is handed over once", async () => {
    const boom = new TypeError("boom");
    const broken = { fetch: () => Promise.reject(boom), txt: () => Promise.resolve(null) };
    const reported: unknown[] = [];
    const onUnexpected = (error: unknown) => {
      reported.push(error);
      throw new Error("the reporter itself failed");
    };
    const resolver = identity({ network: broken, onUnexpected });
    expect(await resolver.handleOf(ALICE)).toEqual({ status: "unavailable" });
    expect(reported).toHaveLength(1);
  });
});

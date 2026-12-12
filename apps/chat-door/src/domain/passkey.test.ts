// The door's chat passkeys against an in-memory store and a software passkey (test/authenticator.ts): registration
// needs the sign-in's challenge, this origin and this rpId; a sign-in assertion opens its own ticket, for its own
// member, once; and forgetting tells the API first.
import { describe, expect, test } from "bun:test";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import type { Ticket } from "@unset-sh/chat-envelope";
import { softPasskey } from "../../test/authenticator.ts";
import type { BrowserRow } from "./browser.ts";
import {
  forgetPasskeys,
  linkWebPasskey,
  offerRetired,
  openRetired,
  type Passkeys,
  registerPasskey,
  signInChallenge,
  type StoredPasskey,
  verifySignIn,
  webSalt,
} from "./passkey.ts";

const RP = { origin: "https://unset.cc", rpId: "unset.cc" };
const LOCAL = "a".repeat(24);
const OTHER = "b".repeat(24);
const SALT = new Uint8Array(32).fill(9);
const WRAPPED = new Uint8Array(40).fill(4);
const row = (localpart = LOCAL) => ({ id: `row-${localpart}`, localpart, did: "did:plc:x" }) as unknown as BrowserRow;
const ticket = (jti: string, localpart = LOCAL) => ({ jti, localpart, gate: "door" }) as unknown as Ticket;

function memory() {
  const kept = new Map<string, StoredPasskey>();
  const retired: StoredPasskey[] = [];
  const retiredChallenges = new Map<string, Uint8Array>();
  const challenges = new Map<string, Uint8Array>();
  const told: string[] = [];
  const salts = new Map<string, Uint8Array>();
  // The API's word on unset.sh passkeys: an assertion is "checked" when its id and challenge are listed here.
  const web = new Map<string, string>();
  let apiUp = true;
  const done = <T>(value: T) => Promise.resolve(value);
  const passkeys: Passkeys = {
    find: (id) => done(kept.get(id) ?? null),
    list: () => done([]),
    forgetOne: (localpart, id) =>
      done(kept.get(id)?.localpart === localpart ? (kept.delete(id), [...kept.values()].length) : null),
    replaceable: (localpart, id) => done(kept.get(id)?.localpart === localpart ? kept.delete(id) : false),
    add: (p) => done(kept.has(p.credentialId) ? "taken" : (kept.set(p.credentialId, p), "added")),
    count: (id, from, to) => {
      const p = kept.get(id);
      if (p?.signCount !== from) return done(false);
      kept.set(id, { ...p, signCount: to });
      return done(true);
    },
    forget: (localpart) => {
      for (const [id, p] of kept)
        if (p.localpart === localpart) {
          kept.delete(id);
          if (p.wrappedKey !== null) retired.unshift(p);
        }
      return done(undefined);
    },
    retired: (localpart) =>
      done(
        [...new Map(retired.filter((p) => p.localpart === localpart).map((p) => [p.credentialId, p.rp])).entries()].map(
          ([credentialId, rp]) => ({ credentialId, rp }),
        ),
      ),
    findRetired: (localpart, id) => {
      const copies = retired.filter((p) => p.localpart === localpart && p.credentialId === id);
      const [newest] = copies;
      if (newest === undefined) return done(null);
      return done({
        credentialId: id,
        rp: newest.rp,
        publicKey: newest.publicKey,
        signCount: Math.max(...copies.map((p) => p.signCount)),
        wrappedKeys: copies.flatMap((p) => (p.wrappedKey === null ? [] : [p.wrappedKey])),
      });
    },
    countRetired: (localpart, id, from, to) => {
      const copies = retired.filter((p) => p.localpart === localpart && p.credentialId === id);
      if (copies.length === 0 || Math.max(...copies.map((p) => p.signCount)) !== from) return done(false);
      for (const [i, p] of retired.entries())
        if (p.localpart === localpart && p.credentialId === id) retired[i] = { ...p, signCount: to };
      return done(true);
    },
    forgetRetired: (localpart) => {
      for (let i = retired.length - 1; i >= 0; i--) if (retired[i]?.localpart === localpart) retired.splice(i, 1);
      return done(undefined);
    },
    offerRetired: (r, challenge) => done(void retiredChallenges.set(r.id, challenge)),
    takeRetired: (r) => {
      const challenge = retiredChallenges.get(r.id) ?? null;
      retiredChallenges.delete(r.id);
      return done(challenge);
    },
    offer: (r, challenge) => done(void challenges.set(r.id, challenge)),
    take: (r) => {
      const challenge = challenges.get(r.id) ?? null;
      challenges.delete(r.id);
      return done(challenge);
    },
    held: (r) => done(challenges.has(r.id)),
    salt: (localpart, fresh) => done(salts.get(localpart) ?? (salts.set(localpart, fresh), fresh)),
  };
  const tellPasskeys = (r: BrowserRow, has: boolean) => done((told.push(`${r.localpart} ${has}`), apiUp));
  const checkWeb = (_viewer: unknown, challenge: string, assertion: { id: string }) =>
    done(web.get(assertion.id) === challenge ? assertion.id : null);
  const random = (n: number) => new Uint8Array(n).fill(7);
  return {
    kept,
    retired,
    told,
    web,
    challenges,
    ports: { passkeys, rp: RP, tellPasskeys, checkWeb, random },
    down: () => (apiUp = false),
  };
}

/** Registers a software passkey for `localpart` through the domain, as the page would. */
async function registered(world: ReturnType<typeof memory>, localpart = LOCAL) {
  const key = softPasskey(new TextEncoder().encode(localpart));
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  await world.ports.passkeys.offer(row(localpart), challenge, 900);
  const made = key.create(RP, Buffer.from(challenge).toString("base64url"), SALT);
  expect(await registerPasskey(world.ports, row(localpart), made.response, WRAPPED)).toBe("added");
  return key;
}

describe("registration", () => {
  test("a passkey made with the sign-in's challenge is kept with its wrapped key, then the API hears yes", async () => {
    const world = memory();
    const key = await registered(world);
    expect(world.kept.get(key.id)).toMatchObject({ localpart: LOCAL, signCount: 0, wrappedKey: WRAPPED });
    expect(world.told).toEqual([`${LOCAL} true`]);
  });

  test("no challenge, another challenge, another origin or another rpId is refused, and nothing is kept", async () => {
    const world = memory();
    const key = softPasskey(new Uint8Array(4));
    const challenge = new Uint8Array(32).fill(1);
    const as = (page: typeof RP, said = challenge) => key.create(page, Buffer.from(said).toString("base64url"), SALT);
    expect(await registerPasskey(world.ports, row(), as(RP).response, null)).toBe("expired");
    for (const [page, said] of [
      [RP, new Uint8Array(32).fill(2)],
      [{ ...RP, origin: "https://unset.sh" }, challenge],
      [{ ...RP, rpId: "unset.sh" }, challenge],
    ] as const) {
      await world.ports.passkeys.offer(row(), challenge, 900);
      expect(await registerPasskey(world.ports, row(), as(page, said).response, null)).toBe("refused");
    }
    expect([world.kept.size, world.told]).toEqual([0, []]);
  });
});

describe("the sign-in gate", () => {
  test("an assertion over the ticket's challenge, by the ticket's member, releases the wrapped key once", async () => {
    const world = memory();
    const key = await registered(world);
    const assertion = key.get(RP, signInChallenge("jti-1"), SALT).response;
    expect(await verifySignIn(world.ports, ticket("jti-1"), assertion)).toEqual({ wrappedKey: WRAPPED });
    // The same assertion again: its counter has not moved past the stored one.
    expect(await verifySignIn(world.ports, ticket("jti-1"), assertion)).toBeNull();
  });

  test("a stale challenge, another origin or rpId, or another member's passkey is refused", async () => {
    const world = memory();
    const key = await registered(world);
    const theirs = await registered(world, OTHER);
    for (const [jti, assertion] of [
      // Made for an earlier ticket.
      ["jti-2", key.get(RP, signInChallenge("jti-old"), SALT).response],
      ["jti-3", key.get({ ...RP, origin: "https://unset.sh" }, signInChallenge("jti-3"), SALT).response],
      ["jti-4", key.get({ ...RP, rpId: "unset.sh" }, signInChallenge("jti-4"), SALT).response],
      // Another member's passkey cannot open this member's ticket.
      ["jti-5", theirs.get(RP, signInChallenge("jti-5"), SALT).response],
      // Not a passkey the door keeps.
      ["jti-6", softPasskey(new Uint8Array(1)).get(RP, signInChallenge("jti-6"), SALT).response],
    ] as const) {
      expect(await verifySignIn(world.ports, ticket(jti), assertion), jti).toBeNull();
    }
  });
});

describe("the member's unset.sh passkey", () => {
  const WEB_ID = "w".repeat(22);
  const said = (id = WEB_ID) => ({ id }) as unknown as AuthenticationResponseJSON;
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
  async function linked(world: ReturnType<typeof memory>) {
    const challenge = new Uint8Array(32).fill(3);
    await world.ports.passkeys.offer(row(), challenge, 900);
    world.web.set(WEB_ID, b64(challenge));
    expect(await linkWebPasskey(world.ports, row(), said(), WRAPPED)).toBe("added");
  }

  test("the salt is given only while the browser holds its challenge, and stays the same", async () => {
    const world = memory();
    expect(await webSalt(world.ports, row())).toBeNull();
    await world.ports.passkeys.offer(row(), new Uint8Array(32), 900);
    const first = await webSalt(world.ports, row());
    expect(first).not.toBeNull();
    expect(await webSalt({ ...world.ports, random: (n) => new Uint8Array(n) }, row())).toEqual(first);
  });

  test("links once the API checks it over the browser's challenge, then opens a ticket through the API", async () => {
    const world = memory();
    await linked(world);
    expect(world.kept.get(WEB_ID)).toMatchObject({
      rp: "web",
      publicKey: null,
      wrappedKey: WRAPPED,
    });
    expect(world.told).toEqual([`${LOCAL} true`]);
    world.web.set(WEB_ID, signInChallenge("jti-1"));
    expect(await verifySignIn(world.ports, ticket("jti-1"), said())).toEqual({
      wrappedKey: WRAPPED,
    });
    // The API refuses an assertion made for another ticket.
    expect(await verifySignIn(world.ports, ticket("jti-2"), said())).toBeNull();
  });

  test("linking again replaces its wrapped key; no challenge, the API's no or another member's row refuses", async () => {
    const world = memory();
    await linked(world);
    const challenge = new Uint8Array(32).fill(5);
    await world.ports.passkeys.offer(row(), challenge, 900);
    world.web.set(WEB_ID, b64(challenge));
    const fresh = new Uint8Array(40).fill(8);
    expect(await linkWebPasskey(world.ports, row(), said(), fresh)).toBe("added");
    expect(world.kept.get(WEB_ID)?.wrappedKey).toEqual(fresh);
    expect(await linkWebPasskey(world.ports, row(), said(), fresh)).toBe("expired");
    await world.ports.passkeys.offer(row(), new Uint8Array(32).fill(6), 900);
    expect(await linkWebPasskey(world.ports, row(), said(), fresh)).toBe("refused");
    const theirs = new Uint8Array(32).fill(1);
    await world.ports.passkeys.offer(row(OTHER), theirs, 900);
    world.web.set(WEB_ID, b64(theirs));
    expect(await linkWebPasskey(world.ports, row(OTHER), said(), fresh)).toBe("refused");
    expect(world.kept.get(WEB_ID)?.localpart).toBe(LOCAL);
  });

  test("another member's ticket cannot use it", async () => {
    const world = memory();
    await linked(world);
    world.web.set(WEB_ID, signInChallenge("jti-9"));
    expect(await verifySignIn(world.ports, ticket("jti-9", OTHER), said())).toBeNull();
  });
});

describe("forgetting", () => {
  test("the API hears none before the member's passkeys go; when it cannot, they stay", async () => {
    const world = memory();
    await registered(world);
    await registered(world, OTHER);
    // A fresh sign-in's challenge, as the page holds right after a setup.
    const signedIn = (w: ReturnType<typeof memory>) => w.ports.passkeys.offer(row(), new Uint8Array(32), 900);
    await signedIn(world);
    world.down();
    expect(await forgetPasskeys(world.ports, row())).toBe("unavailable");
    expect(world.kept.size).toBe(2);
    const up = memory();
    const kept = await registered(up);
    await registered(up, OTHER);
    await signedIn(up);
    expect(await forgetPasskeys(up.ports, row())).toBe("forgotten");
    expect(up.kept.has(kept.id)).toBe(false);
    expect(up.kept.size).toBe(1);
    expect(up.told.at(-1)).toBe(`${LOCAL} false`);
  });

  test("a browser without a live sign-in challenge forgets nothing, and the API hears nothing", async () => {
    const world = memory();
    await registered(world);
    const told = world.told.length;
    expect(await forgetPasskeys(world.ports, row())).toBe("expired");
    expect([world.kept.size, world.told.length]).toEqual([1, told]);
  });
});

describe("retired passkeys", () => {
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
  /** A new recovery key, as the page forgets after its setup. */
  async function reset(world: ReturnType<typeof memory>) {
    await world.ports.passkeys.offer(row(), new Uint8Array(32), 900);
    expect(await forgetPasskeys(world.ports, row())).toBe("forgotten");
  }

  test("a reset retires a passkey: it no longer signs in, but its assertion opens its old wrapped key once", async () => {
    const world = memory();
    const key = await registered(world);
    await reset(world);
    expect(
      await verifySignIn(world.ports, ticket("jti-1"), key.get(RP, signInChallenge("jti-1"), SALT).response),
    ).toBeNull();
    const offer = await offerRetired(world.ports, row());
    expect(offer).toMatchObject({ credentials: [{ id: key.id, rp: "door" }], salt: null });
    const assertion = key.get(RP, b64(offer?.challenge ?? new Uint8Array()), SALT).response;
    expect(await openRetired(world.ports, row(), assertion)).toEqual([WRAPPED]);
    expect(await openRetired(world.ports, row(), assertion)).toBe("expired");
    // Drawing it is not a fresh sign-in: forgetting still needs the registration challenge.
    await world.ports.passkeys.take(row());
    await offerRetired(world.ports, row());
    expect(await world.ports.passkeys.held(row())).toBe(false);
  });

  test("another challenge, another origin or another member's browser is refused", async () => {
    const world = memory();
    const key = await registered(world);
    await reset(world);
    for (const [page, said] of [
      [RP, b64(new Uint8Array(32).fill(2))],
      [{ ...RP, origin: "https://unset.sh" }, null],
    ] as const) {
      const offer = await offerRetired(world.ports, row());
      const assertion = key.get(page, said ?? b64(offer?.challenge ?? new Uint8Array()), SALT).response;
      expect(await openRetired(world.ports, row(), assertion)).toBe("refused");
    }
    expect(await offerRetired(world.ports, row(OTHER))).toBeNull();
    await world.ports.passkeys.offerRetired(row(OTHER), new Uint8Array(32).fill(7), 300);
    const theirs = key.get(RP, b64(new Uint8Array(32).fill(7)), SALT).response;
    expect(await openRetired(world.ports, row(OTHER), theirs)).toBe("refused");
  });

  test("kept through two resets it opens both old keys, newest first; one without PRF is not kept", async () => {
    const world = memory();
    const newer = new Uint8Array(40).fill(6);
    await registered(world);
    const first = [...world.kept.values()][0] as StoredPasskey;
    await reset(world);
    await world.ports.passkeys.add({ ...first, wrappedKey: newer });
    await world.ports.passkeys.add({ ...first, credentialId: "n".repeat(22), wrappedKey: null });
    await reset(world);
    const listed = await offerRetired(world.ports, row());
    expect(listed?.credentials).toEqual([{ id: first.credentialId, rp: "door" }]);
    expect((await world.ports.passkeys.findRetired(LOCAL, first.credentialId))?.wrappedKeys).toEqual([newer, WRAPPED]);
  });

  test("an unset.sh passkey is checked by the API, and its offer carries the member's salt", async () => {
    const world = memory();
    const id = "w".repeat(22);
    const challenge = new Uint8Array(32).fill(3);
    await world.ports.passkeys.offer(row(), challenge, 900);
    world.web.set(id, b64(challenge));
    expect(await linkWebPasskey(world.ports, row(), { id } as AuthenticationResponseJSON, WRAPPED)).toBe("added");
    await reset(world);
    const offer = await offerRetired(world.ports, row());
    expect(offer?.salt).toEqual(await world.ports.passkeys.salt(LOCAL, new Uint8Array(32)));
    const said = { id } as AuthenticationResponseJSON;
    expect(await openRetired(world.ports, row(), said)).toBe("refused");
    await offerRetired(world.ports, row());
    world.web.set(id, b64(new Uint8Array(32).fill(7)));
    expect(await openRetired(world.ports, row(), said)).toEqual([WRAPPED]);
  });

  test("linking an unset.sh passkey again after a reset keeps its retired copies", async () => {
    const world = memory();
    const id = "w".repeat(22);
    const said = { id } as AuthenticationResponseJSON;
    const link = async (fill: number, wrapped: Uint8Array) => {
      const challenge = new Uint8Array(32).fill(fill);
      await world.ports.passkeys.offer(row(), challenge, 900);
      world.web.set(id, b64(challenge));
      expect(await linkWebPasskey(world.ports, row(), said, wrapped)).toBe("added");
    };
    await link(3, WRAPPED);
    await reset(world);
    const current = new Uint8Array(40).fill(8);
    await link(4, current);
    await link(5, new Uint8Array(40).fill(9));
    expect((await world.ports.passkeys.findRetired(LOCAL, id))?.wrappedKeys).toEqual([WRAPPED]);
    expect(world.kept.get(id)?.wrappedKey).toEqual(new Uint8Array(40).fill(9));
  });

  test("deleting the member's history deletes their retired passkeys", async () => {
    const world = memory();
    await registered(world);
    await reset(world);
    await world.ports.passkeys.forgetRetired(LOCAL);
    expect(await offerRetired(world.ports, row())).toBeNull();
  });
});

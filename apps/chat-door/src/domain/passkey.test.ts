// The door's chat passkeys against an in-memory store and a software passkey (test/authenticator.ts): registration
// needs the sign-in's challenge, this origin and this rpId; a sign-in assertion opens its own ticket, for its own
// member, once; and forgetting tells the API first.
import { describe, expect, test } from "bun:test";
import type { Ticket } from "@unset-sh/chat-envelope";
import { softPasskey } from "../../test/authenticator.ts";
import type { BrowserRow } from "./browser.ts";
import {
  forgetPasskeys,
  type Passkeys,
  registerPasskey,
  signInChallenge,
  type StoredPasskey,
  verifySignIn,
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
  const challenges = new Map<string, Uint8Array>();
  const told: string[] = [];
  let apiUp = true;
  const done = <T>(value: T) => Promise.resolve(value);
  const passkeys: Passkeys = {
    find: (id) => done(kept.get(id) ?? null),
    list: () => done([]),
    forgetOne: () => done(null),
    add: (p) => done(kept.has(p.credentialId) ? "taken" : (kept.set(p.credentialId, p), "added")),
    count: (id, from, to) => {
      const p = kept.get(id);
      if (p?.signCount !== from) return done(false);
      kept.set(id, { ...p, signCount: to });
      return done(true);
    },
    forget: (localpart) => {
      for (const [id, p] of kept) if (p.localpart === localpart) kept.delete(id);
      return done(undefined);
    },
    offer: (r, challenge) => done(void challenges.set(r.id, challenge)),
    take: (r) => {
      const challenge = challenges.get(r.id) ?? null;
      challenges.delete(r.id);
      return done(challenge);
    },
    held: (r) => done(challenges.has(r.id)),
  };
  const tellPasskeys = (r: BrowserRow, has: boolean) => done((told.push(`${r.localpart} ${has}`), apiUp));
  return { kept, told, ports: { passkeys, rp: RP, tellPasskeys }, down: () => (apiUp = false) };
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

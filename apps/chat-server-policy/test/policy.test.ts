// The room policy, black-box against Synapse and MAS from the root compose.yaml's `chat` profile:
//   docker compose --profile chat up -d --build synapse mas
// with the four variables that file names. Users and their tokens come from MAS's admin API, as chat-admin will mint
// them. Paths and bodies are the Matrix client-server API v1.18.
import { beforeAll, describe, expect, test } from "bun:test";

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`policy.test.ts needs Synapse and MAS: set ${name} (root compose.yaml, profile chat)`);
  return value;
};
const SYNAPSE = env("SYNAPSE_URL");
const MAS = env("MAS_ADMIN_URL");
const CLIENT = `${env("MAS_CLIENT_ID")}:${env("MAS_CLIENT_SECRET")}`;

type Answer = { status: number; body: Record<string, unknown> };
type User = { userId: string; token: string };

async function json(res: Response): Promise<Answer> {
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function adminToken(): Promise<string> {
  const res = await fetch(`${MAS}/oauth2/token`, {
    method: "POST",
    headers: { authorization: `Basic ${btoa(CLIENT)}` },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "urn:mas:admin" }),
  });
  const { status, body } = await json(res);
  if (status !== 200 || typeof body.access_token !== "string") throw new Error(`MAS token: ${status}`);
  return body.access_token;
}

/** A MAS user and a personal session for one device, as chat-admin's create_account and mint_session do. */
async function newUser(admin: string, name: string): Promise<User> {
  const call = async (path: string, body: unknown) => {
    const headers = { authorization: `Bearer ${admin}`, "content-type": "application/json" };
    const res = await fetch(`${MAS}/api/admin/v1${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    const answer = await json(res);
    if (answer.status !== 201) throw new Error(`MAS ${path}: ${answer.status}`);
    return answer.body.data as { id: string; attributes: Record<string, unknown> };
  };
  const username = `${name}${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const user = await call("/users", { username });
  const scope = `urn:matrix:client:api:* urn:matrix:client:device:${name.toUpperCase()}`;
  const session = await call("/personal-sessions", {
    actor_user_id: user.id,
    human_name: "test",
    scope,
    expires_in: 600,
  });
  const whoami = await json(
    await fetch(`${SYNAPSE}/_matrix/client/v3/account/whoami`, {
      headers: { authorization: `Bearer ${String(session.attributes.access_token)}` },
    }),
  );
  return { userId: String(whoami.body.user_id), token: String(session.attributes.access_token) };
}

let txn = 0;
async function call(user: User, method: string, path: string, body?: unknown): Promise<Answer> {
  const headers = { authorization: `Bearer ${user.token}`, "content-type": "application/json" };
  const init = { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
  return json(await fetch(`${SYNAPSE}/_matrix/client/v3${path}`, init));
}
const room = (id: string) => `/rooms/${encodeURIComponent(id)}`;
const send = (user: User, id: string, type: string, content: unknown) =>
  call(user, "PUT", `${room(id)}/send/${type}/t${++txn}`, content);
const join = (user: User, id: string) => call(user, "POST", `/join/${encodeURIComponent(id)}`, {});

// What matrix-js-sdk's Rust crypto puts in a Megolm event; the values are fake.
const MEGOLM = {
  algorithm: "m.megolm.v1.aes-sha2",
  ciphertext: "AwgAEnB5bGlrZSBjaXBoZXJ0ZXh0",
  sender_key: "c2VuZGVyLWtleQ",
  device_id: "ALICE",
  session_id: "c2Vzc2lvbi1pZA",
};
const refused = { status: 403, errcode: "M_FORBIDDEN" };
const outcome = ({ status, body }: Answer) => ({ status, errcode: body.errcode });

let alice: User;
let bob: User;
let carol: User;
const dm = (invitee: User) => ({ preset: "trusted_private_chat", is_direct: true, invite: [invitee.userId] });

async function request(): Promise<string> {
  const created = await call(alice, "POST", "/createRoom", dm(bob));
  expect(created.status).toBe(200);
  return created.body.room_id as string;
}
async function conversation(): Promise<string> {
  const id = await request();
  expect((await join(bob, id)).status).toBe(200);
  return id;
}

beforeAll(async () => {
  const admin = await adminToken();
  [alice, bob, carol] = await Promise.all([newUser(admin, "alice"), newUser(admin, "bob"), newUser(admin, "carol")]);
});

describe("only an encrypted DM can be created", () => {
  test("a room without is_direct is refused", async () => {
    const { is_direct: _, ...body } = dm(bob);
    expect(outcome(await call(alice, "POST", "/createRoom", body))).toEqual(refused);
  });

  test("a room with two invitees is refused", async () => {
    const body = { ...dm(bob), invite: [bob.userId, carol.userId] };
    expect(outcome(await call(alice, "POST", "/createRoom", body))).toEqual(refused);
  });

  test("any other room is refused", async () => {
    const attempts: unknown[] = [
      { ...dm(bob), preset: "private_chat" },
      { ...dm(bob), name: "our plans" },
      { ...dm(bob), initial_state: [{ type: "m.room.encryption", state_key: "", content: { algorithm: "none" } }] },
      { ...dm(bob), invite: [] },
      { preset: "trusted_private_chat", is_direct: true },
    ];
    for (const body of attempts) expect(outcome(await call(alice, "POST", "/createRoom", body))).toEqual(refused);
  });

  test("a DM gets Megolm encryption", async () => {
    const id = await request();
    const state = await call(alice, "GET", `${room(id)}/state/m.room.encryption/`);
    expect(state.body.algorithm).toBe("m.megolm.v1.aes-sha2");
  });
});

describe("no message before the request is accepted", () => {
  test("m.room.encrypted is refused before the invitee joins, from either side, and taken after", async () => {
    const id = await request();
    expect(outcome(await send(alice, id, "m.room.encrypted", MEGOLM))).toEqual(refused);
    expect(outcome(await send(bob, id, "m.room.encrypted", MEGOLM))).toEqual(refused);
    expect((await join(bob, id)).status).toBe(200);
    expect((await send(alice, id, "m.room.encrypted", MEGOLM)).status).toBe(200);
    expect((await send(bob, id, "m.room.encrypted", { ...MEGOLM, device_id: "BOB" })).status).toBe(200);
  });

  test("a third person can't be invited", async () => {
    const id = await conversation();
    const invited = await call(alice, "POST", `${room(id)}/invite`, { user_id: carol.userId });
    expect(outcome(invited)).toEqual(refused);
  });
});

describe("a membership event carries no text", () => {
  test("a reason or an extra key is refused on invite and leave, a plain invite, leave and join taken", async () => {
    const id = await request();
    const member = (content: unknown) => call(alice, "PUT", `${room(id)}/state/m.room.member/${bob.userId}`, content);
    expect(outcome(await call(bob, "POST", `${room(id)}/leave`, { reason: "meet at 6" }))).toEqual(refused);
    expect((await call(bob, "POST", `${room(id)}/leave`, {})).status).toBe(200);
    const invite = (body: object) => call(alice, "POST", `${room(id)}/invite`, { user_id: bob.userId, ...body });
    expect(outcome(await invite({ reason: "meet at 6" }))).toEqual(refused);
    expect(outcome(await member({ membership: "invite", note: "meet at 6" }))).toEqual(refused);
    expect(outcome(await member({ membership: "invite", is_direct: "meet at 6" }))).toEqual(refused);
    expect((await invite({})).status).toBe(200);
    expect((await join(bob, id)).status).toBe(200);
  });
});

describe("an accepted DM takes only ciphertext, quick reactions and own redactions", () => {
  let id: string;
  let fromAlice: string;
  beforeAll(async () => {
    id = await conversation();
    const sent = await send(alice, id, "m.room.encrypted", MEGOLM);
    expect(sent.status).toBe(200);
    fromAlice = sent.body.event_id as string;
  });

  test("a plain m.room.message is refused", async () => {
    expect(outcome(await send(alice, id, "m.room.message", { msgtype: "m.text", body: "hello" }))).toEqual(refused);
  });

  test("ciphertext that is not exactly Megolm is refused", async () => {
    for (const content of [
      { ...MEGOLM, body: "hello" },
      { ...MEGOLM, algorithm: "m.olm.v1.curve25519-aes-sha2" },
    ]) {
      expect(outcome(await send(alice, id, "m.room.encrypted", content))).toEqual(refused);
    }
  });

  test("a reply to a message here is taken", async () => {
    const reply = { ...MEGOLM, "m.relates_to": { "m.in_reply_to": { event_id: fromAlice } } };
    expect((await send(bob, id, "m.room.encrypted", reply)).status).toBe(200);
  });

  test("a reaction is taken only with one of the eight quick keys", async () => {
    const react = (key: string) => ({ "m.relates_to": { rel_type: "m.annotation", event_id: fromAlice, key } });
    expect((await send(bob, id, "m.reaction", react("\u{1F44D}"))).status).toBe(200);
    expect(outcome(await send(bob, id, "m.reaction", react("meet at 6")))).toEqual(refused);
  });

  test("a redaction of the other person's event is refused, of one's own taken", async () => {
    const redact = (user: User, eventId: string) =>
      call(user, "PUT", `${room(id)}/redact/${encodeURIComponent(eventId)}/t${++txn}`, {});
    expect(outcome(await redact(bob, fromAlice))).toEqual(refused);
    expect((await redact(alice, fromAlice)).status).toBe(200);
  });

  test("state after creation is refused: m.room.retention and m.room.name", async () => {
    const set = (type: string, content: unknown) => call(alice, "PUT", `${room(id)}/state/${type}/`, content);
    expect(outcome(await set("m.room.retention", { max_lifetime: 1000 }))).toEqual(refused);
    expect(outcome(await set("m.room.name", { name: "our plans" }))).toEqual(refused);
  });
});

describe("a new account sends at most 10 message requests a day", () => {
  // room_policy.py's YOUNG_INVITES_PER_DAY. The root compose raises rc_invites, so only the module refuses here.
  const YOUNG_INVITES_PER_DAY = 10;

  test("the first 10 are taken, the 11th refused, whoever it invites", async () => {
    const dave = await newUser(await adminToken(), "dave");
    for (let sent = 0; sent < YOUNG_INVITES_PER_DAY; sent++) {
      expect((await call(dave, "POST", "/createRoom", dm(bob))).status).toBe(200);
    }
    expect(outcome(await call(dave, "POST", "/createRoom", dm(bob)))).toEqual(refused);
    expect(outcome(await call(dave, "POST", "/createRoom", dm(carol)))).toEqual(refused);
  });
});

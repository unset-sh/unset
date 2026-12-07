// The room policy, black-box against Synapse from the root compose.yaml's `chat` profile:
//   docker compose --profile chat up -d --build synapse
// with SYNAPSE_URL. Users sign in with tickets, as the chat door signs them in (ticket.ts). Paths and bodies are the
// Matrix client-server API v1.18.
import { beforeAll, describe, expect, test } from "bun:test";
import { friendTicket, serverTicket, signIn } from "./ticket.ts";

const SYNAPSE = process.env.SYNAPSE_URL ?? "";
if (SYNAPSE === "") throw new Error("policy.test.ts needs Synapse: set SYNAPSE_URL (root compose.yaml, profile chat)");

type Answer = { status: number; body: Record<string, unknown> };
type User = { userId: string; token: string };

async function json(res: Response): Promise<Answer> {
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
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
  device_id: "ALICE0DEVICE0001",
  session_id: "c2Vzc2lvbi1pZA",
};
const refused = { status: 403, errcode: "M_FORBIDDEN" };
const outcome = ({ status, body }: Answer) => ({ status, errcode: body.errcode });

let alice: User;
let bob: User;
let carol: User;
const dm = (invitee: User) => ({ preset: "trusted_private_chat", is_direct: true, invite: [invitee.userId] });

/** A request from alice to a new bob: one person takes one pending request from another. */
async function request(): Promise<string> {
  bob = await signIn(SYNAPSE);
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
  [alice, bob, carol] = await Promise.all([signIn(SYNAPSE), signIn(SYNAPSE), signIn(SYNAPSE)]);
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

describe("a request carries one intro, and nothing else before it is accepted", () => {
  // room_policy.py's INTRO_CIPHERTEXT.
  const INTRO_CIPHERTEXT = 2400;
  const sized = (length: number) => ({ ...MEGOLM, ciphertext: "A".repeat(length) });
  const intro = async (user: User, id: string): Promise<Answer> =>
    json(
      await fetch(`${SYNAPSE}/_synapse/client/unset/intro?room_id=${encodeURIComponent(id)}`, {
        headers: { authorization: `Bearer ${user.token}` },
      }),
    );

  test("the inviter's intro is taken, and only the invitee reads it, before joining", async () => {
    const id = await request();
    expect((await intro(bob, id)).status).toBe(404);
    const sent = await send(alice, id, "m.room.encrypted", sized(INTRO_CIPHERTEXT));
    expect(sent.status).toBe(200);
    // Synapse itself shows an invitee no room event.
    expect(
      (await call(bob, "GET", `${room(id)}/event/${encodeURIComponent(sent.body.event_id as string)}`)).status,
    ).toBe(404);
    const read = await intro(bob, id);
    expect(read).toEqual({
      status: 200,
      body: {
        event_id: sent.body.event_id,
        room_id: id,
        sender: alice.userId,
        type: "m.room.encrypted",
        content: sized(INTRO_CIPHERTEXT),
        origin_server_ts: expect.any(Number),
      },
    });
    for (const user of [alice, carol]) expect((await intro(user, id)).status).toBe(404);
    expect((await join(bob, id)).status).toBe(200);
    expect((await intro(bob, id)).status).toBe(404);
  });

  test("a second or oversize intro, a reply, a reaction, or the invitee's message is refused", async () => {
    const oversize = await request();
    expect(outcome(await send(alice, oversize, "m.room.encrypted", sized(INTRO_CIPHERTEXT + 1)))).toEqual(refused);
    // Clear text in the ciphertext, key fields longer than a key, or a device id not in the page's form, are refused too.
    for (const content of [
      { ...MEGOLM, ciphertext: "meet me at 6, bring cash" },
      { ...MEGOLM, session_id: "A".repeat(44) },
      { ...MEGOLM, sender_key: "A".repeat(44) },
      { ...MEGOLM, sender_key: "not base64!" },
      { ...MEGOLM, device_id: "D".repeat(17) },
      { ...MEGOLM, device_id: "meet me at 6 now" },
    ])
      expect(outcome(await send(alice, oversize, "m.room.encrypted", content))).toEqual(refused);

    const id = await request();
    expect(outcome(await send(bob, id, "m.room.encrypted", MEGOLM))).toEqual(refused);
    const intro = await send(alice, id, "m.room.encrypted", MEGOLM);
    expect(intro.status).toBe(200);
    const introId = intro.body.event_id as string;
    expect(outcome(await send(alice, id, "m.room.encrypted", MEGOLM))).toEqual(refused);
    const reply = { ...MEGOLM, "m.relates_to": { "m.in_reply_to": { event_id: introId } } };
    expect(outcome(await send(alice, id, "m.room.encrypted", reply))).toEqual(refused);
    const react = { "m.relates_to": { rel_type: "m.annotation", event_id: introId, key: "\u{1F44D}" } };
    expect(outcome(await send(alice, id, "m.reaction", react))).toEqual(refused);
    expect(outcome(await send(bob, id, "m.reaction", react))).toEqual(refused);
  });

  test("a plain intro is refused, and after the accept both people write", async () => {
    const id = await request();
    expect(outcome(await send(alice, id, "m.room.message", { msgtype: "m.text", body: "hi" }))).toEqual(refused);
    expect((await send(alice, id, "m.room.encrypted", MEGOLM)).status).toBe(200);
    expect((await join(bob, id)).status).toBe(200);
    expect((await send(alice, id, "m.room.encrypted", MEGOLM)).status).toBe(200);
    expect((await send(bob, id, "m.room.encrypted", { ...MEGOLM, device_id: "BOB0DEVICE000001" })).status).toBe(200);
  });

  test("an intro redacted is not served, and no other takes its place", async () => {
    const [ann, ben] = await Promise.all([signIn(SYNAPSE), signIn(SYNAPSE)]);
    const id = (await call(ann, "POST", "/createRoom", dm(ben))).body.room_id as string;
    const sent = await send(ann, id, "m.room.encrypted", MEGOLM);
    expect(sent.status).toBe(200);
    const redact = `${room(id)}/redact/${encodeURIComponent(sent.body.event_id as string)}/t${++txn}`;
    expect((await call(ann, "PUT", redact, {})).status).toBe(200);
    expect((await intro(ben, id)).status).toBe(404);
    expect(outcome(await send(ann, id, "m.room.encrypted", MEGOLM))).toEqual(refused);
    expect((await intro(ben, id)).status).toBe(404);
  });

  test("after a decline and a new invite, the old intro is not served and no new one is taken", async () => {
    const [ann, ben] = await Promise.all([signIn(SYNAPSE), signIn(SYNAPSE)]);
    const id = (await call(ann, "POST", "/createRoom", dm(ben))).body.room_id as string;
    expect((await send(ann, id, "m.room.encrypted", MEGOLM)).status).toBe(200);
    expect((await intro(ben, id)).status).toBe(200);
    expect((await call(ben, "POST", `${room(id)}/leave`, {})).status).toBe(200);
    expect((await call(ann, "POST", `${room(id)}/invite`, { user_id: ben.userId })).status).toBe(200);
    expect((await intro(ben, id)).status).toBe(404);
    expect(outcome(await send(ann, id, "m.room.encrypted", MEGOLM))).toEqual(refused);
  });

  test("no intro once the invitee declined", async () => {
    const id = await request();
    expect((await call(bob, "POST", `${room(id)}/leave`, {})).status).toBe(200);
    expect(outcome(await send(alice, id, "m.room.encrypted", MEGOLM))).toEqual(refused);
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

  test("a reference to a message here is taken (in-room verification), any other relation refused", async () => {
    const relates = (relation: unknown) => ({ ...MEGOLM, "m.relates_to": relation });
    expect(
      (await send(bob, id, "m.room.encrypted", relates({ rel_type: "m.reference", event_id: fromAlice }))).status,
    ).toBe(200);
    for (const relation of [
      { rel_type: "m.reference", event_id: "$not-here" },
      { rel_type: "m.replace", event_id: fromAlice },
      { rel_type: "m.thread", event_id: fromAlice },
      { rel_type: "m.reference", event_id: fromAlice, key: "meet at 6" },
    ])
      // Synapse's own relation checks refuse some first (400), the policy the rest (403).
      expect([400, 403]).toContain((await send(bob, id, "m.room.encrypted", relates(relation))).status);
    // The SDK's own form, a plain m.room.message and m.key.verification.*, stays refused: the page encrypts them.
    expect(
      outcome(
        await send(bob, id, "m.key.verification.ready", {
          "m.relates_to": { rel_type: "m.reference", event_id: fromAlice },
        }),
      ),
    ).toEqual(refused);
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

  test("a redaction of one's own state event, or of an event in another room, is refused", async () => {
    // Keep both rooms independent of the invitation quota consumed by earlier cases.
    const [sender, receiver] = await Promise.all([signIn(SYNAPSE), signIn(SYNAPSE)]);
    const joined = async () => {
      const created = await call(sender, "POST", "/createRoom", dm(receiver));
      expect(created.status).toBe(200);
      const roomId = created.body.room_id;
      if (typeof roomId !== "string") throw new Error("room creation returned no room id");
      expect((await join(receiver, roomId)).status).toBe(200);
      return roomId;
    };
    const here = await joined();
    const redact = (eventId: string) =>
      call(sender, "PUT", `${room(here)}/redact/${encodeURIComponent(eventId)}/t${++txn}`, {});
    const own = await call(
      sender,
      "GET",
      `${room(here)}/state/m.room.member/${encodeURIComponent(sender.userId)}?format=event`,
    );
    expect(own.body.event_id).toStartWith("$");
    expect(outcome(await redact(own.body.event_id as string))).toEqual(refused);
    const elsewhere = await send(sender, await joined(), "m.room.encrypted", MEGOLM);
    expect(elsewhere.body.event_id).toStartWith("$");
    expect(outcome(await redact(elsewhere.body.event_id as string))).toEqual(refused);
  });

  test("state after creation is refused: m.room.retention and m.room.name", async () => {
    const set = (type: string, content: unknown) => call(alice, "PUT", `${room(id)}/state/${type}/`, content);
    expect(outcome(await set("m.room.retention", { max_lifetime: 1000 }))).toEqual(refused);
    expect(outcome(await set("m.room.name", { name: "our plans" }))).toEqual(refused);
  });
});

describe("an attachment goes only inside Megolm, once both people have joined", () => {
  // The chat page's m.image: its `file` block (url, key, iv, hashes) is inside the ciphertext, so the server sees the
  // same m.room.encrypted as for text, about this long.
  const attachment = { ...MEGOLM, ciphertext: "A".repeat(1800) };
  const plainImage = (file: Record<string, unknown>) => ({ msgtype: "m.image", body: "photo.jpg", ...file });
  // Their own pair: a new account sends at most 10 requests a day, which the blocks above use up for alice.
  let sender: User;
  let receiver: User;
  const pair = async (): Promise<string> => {
    receiver = await signIn(SYNAPSE);
    const created = await call(sender, "POST", "/createRoom", dm(receiver));
    expect(created.status).toBe(200);
    return created.body.room_id as string;
  };
  const joined = async (): Promise<string> => {
    const id = await pair();
    expect((await join(receiver, id)).status).toBe(200);
    return id;
  };
  beforeAll(async () => {
    sender = await signIn(SYNAPSE);
  });

  test("before the invitee joins, their attachment and the inviter's second event are refused", async () => {
    const id = await pair();
    expect(outcome(await send(receiver, id, "m.room.encrypted", attachment))).toEqual(refused);
    expect((await send(sender, id, "m.room.encrypted", MEGOLM)).status).toBe(200);
    expect(outcome(await send(sender, id, "m.room.encrypted", attachment))).toEqual(refused);
  });

  test("after both joined, an encrypted attachment is taken from either", async () => {
    const id = await joined();
    expect((await send(sender, id, "m.room.encrypted", attachment)).status).toBe(200);
    expect((await send(receiver, id, "m.room.encrypted", attachment)).status).toBe(200);
  });

  test("a plaintext m.image, with a bare url or a file block, is refused even after both joined", async () => {
    const id = await joined();
    const file = { url: "mxc://unset.test/abc", key: {}, iv: "AAAAAAAAAAAAAAAAAAAAAA", hashes: { sha256: "x" } };
    for (const content of [plainImage({ url: "mxc://unset.test/abc" }), plainImage({ file })])
      expect(outcome(await send(sender, id, "m.room.message", content))).toEqual(refused);
  });
});

describe("a new account sends at most 10 message requests a day", () => {
  // room_policy.py's YOUNG_INVITES_PER_DAY. The root compose raises rc_room_creation, so only the module refuses here.
  const YOUNG_INVITES_PER_DAY = 10;

  test("the first 10 are taken, the 11th refused, whoever it invites", async () => {
    const dave = await signIn(SYNAPSE);
    for (let sent = 0; sent < YOUNG_INVITES_PER_DAY; sent++) {
      expect((await call(dave, "POST", "/createRoom", dm(await signIn(SYNAPSE)))).status).toBe(200);
    }
    expect(outcome(await call(dave, "POST", "/createRoom", dm(bob)))).toEqual(refused);
    expect(outcome(await call(dave, "POST", "/createRoom", dm(carol)))).toEqual(refused);
  });
});

const ignore = (user: User, others: User[]) =>
  call(user, "PUT", `/user/${encodeURIComponent(user.userId)}/account_data/m.ignored_user_list`, {
    ignored_users: Object.fromEntries(others.map((other) => [other.userId, {}])),
  });

describe("one person has at most 20 pending requests from distinct people a day", () => {
  // room_policy.py's PENDING_PER_DAY.
  const PENDING_PER_DAY = 20;

  test("the 21st is refused; one from someone they ignore does not count, and a decline frees a place", async () => {
    const erin = await signIn(SYNAPSE);
    const [ignoredOne, ...askers] = await Promise.all(
      Array.from({ length: PENDING_PER_DAY + 2 }, () => signIn(SYNAPSE)),
    );
    if (ignoredOne === undefined) throw new Error("no users");
    expect((await ignore(erin, [ignoredOne])).status).toBe(200);
    expect((await call(ignoredOne, "POST", "/createRoom", dm(erin))).status).toBe(200);
    const rooms: string[] = [];
    for (const asker of askers.slice(0, PENDING_PER_DAY)) {
      const created = await call(asker, "POST", "/createRoom", dm(erin));
      expect(created.status).toBe(200);
      rooms.push(created.body.room_id as string);
    }
    const last = askers[PENDING_PER_DAY];
    if (last === undefined) throw new Error("no last asker");
    expect(outcome(await call(last, "POST", "/createRoom", dm(erin)))).toEqual(refused);
    expect((await call(erin, "POST", `${room(rooms[0] ?? "")}/leave`, {})).status).toBe(200);
    expect((await call(last, "POST", "/createRoom", dm(erin))).status).toBe(200);
  });

  test("one pending request from the same person; a decline lets them ask again", async () => {
    const [asker, asked] = await Promise.all([signIn(SYNAPSE), signIn(SYNAPSE)]);
    const first = await call(asker, "POST", "/createRoom", dm(asked));
    expect(first.status).toBe(200);
    expect(outcome(await call(asker, "POST", "/createRoom", dm(asked)))).toEqual(refused);
    expect((await call(asked, "POST", `${room(first.body.room_id as string)}/leave`, {})).status).toBe(200);
    expect((await call(asker, "POST", "/createRoom", dm(asked))).status).toBe(200);
  });
});

describe("a block stops messages both ways", () => {
  test("no message or reaction goes either way while either ignores the other; both write again after", async () => {
    const [blocker, blocked] = await Promise.all([signIn(SYNAPSE), signIn(SYNAPSE)]);
    const created = await call(blocked, "POST", "/createRoom", dm(blocker));
    const id = created.body.room_id as string;
    expect((await join(blocker, id)).status).toBe(200);
    const first = await send(blocked, id, "m.room.encrypted", MEGOLM);
    expect(first.status).toBe(200);
    const react = { "m.relates_to": { rel_type: "m.annotation", event_id: first.body.event_id, key: "\u{1F44D}" } };

    expect((await ignore(blocker, [blocked])).status).toBe(200);
    for (const from of [blocker, blocked]) {
      expect(outcome(await send(from, id, "m.room.encrypted", MEGOLM))).toEqual(refused);
      expect(outcome(await send(from, id, "m.reaction", react))).toEqual(refused);
    }
    expect(outcome(await call(blocker, "POST", "/createRoom", dm(blocked)))).toEqual(refused);

    expect((await ignore(blocker, [])).status).toBe(200);
    expect((await send(blocker, id, "m.room.encrypted", MEGOLM)).status).toBe(200);
    expect((await send(blocked, id, "m.reaction", react)).status).toBe(200);
  });
});

describe("a request from someone the invitee ignores", () => {
  test("is taken as Synapse's own ignore takes it, and never reaches the invitee's sync", async () => {
    const [blocker, blocked] = await Promise.all([signIn(SYNAPSE), signIn(SYNAPSE)]);
    expect((await ignore(blocker, [blocked])).status).toBe(200);
    const hidden = await call(blocked, "POST", "/createRoom", dm(blocker));
    expect(hidden.status).toBe(200);
    // Its intro is taken too, so the sender sees nothing refused, and the module never serves it.
    const hiddenId = hidden.body.room_id as string;
    expect((await send(blocked, hiddenId, "m.room.encrypted", MEGOLM)).status).toBe(200);
    const intro = await fetch(`${SYNAPSE}/_synapse/client/unset/intro?room_id=${encodeURIComponent(hiddenId)}`, {
      headers: { authorization: `Bearer ${blocker.token}` },
    });
    expect(intro.status).toBe(404);
    const shown = await call(carol, "POST", "/createRoom", dm(blocker));
    expect(shown.status).toBe(200);
    const invites = Object.keys(((await call(blocker, "GET", "/sync")).body.rooms as { invite?: object }).invite ?? {});
    expect(invites).toEqual([shown.body.room_id as string]);
  });
});

describe("a request between friends is accepted at once", () => {
  const localpart = (user: User) => user.userId.slice(1, user.userId.indexOf(":"));
  const vouch = (ticket: string) =>
    fetch(`${SYNAPSE}/_synapse/client/unset/friend`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
  async function joined(user: User, id: string): Promise<boolean> {
    for (let i = 0; i < 50; i++) {
      if ((await call(user, "GET", "/joined_rooms")).body.joined_rooms?.toString().includes(id)) return true;
      await Bun.sleep(100);
    }
    return false;
  }

  test("the API's word joins the invitee to the next request, once, and lists it as direct", async () => {
    const [asker, friend] = await Promise.all([signIn(SYNAPSE), signIn(SYNAPSE)]);
    expect((await vouch(await friendTicket(localpart(asker), localpart(friend)))).status).toBe(200);
    const created = await call(asker, "POST", "/createRoom", dm(friend));
    const id = created.body.room_id as string;
    expect(await joined(friend, id)).toBe(true);
    expect((await send(asker, id, "m.room.encrypted", MEGOLM)).status).toBe(200);
    expect((await send(asker, id, "m.room.encrypted", MEGOLM)).status).toBe(200);
    expect((await send(friend, id, "m.room.encrypted", { ...MEGOLM, device_id: "BOB0DEVICE000001" })).status).toBe(200);
    const direct = await call(friend, "GET", `/user/${encodeURIComponent(friend.userId)}/account_data/m.direct`);
    expect(direct.body[asker.userId]).toEqual([id]);

    const next = (await call(asker, "POST", "/createRoom", dm(friend))).body.room_id as string;
    await Bun.sleep(1000);
    expect((await call(friend, "GET", "/joined_rooms")).body.joined_rooms).not.toContain(next);
  });

  test("without it, or from someone the invitee ignores, the request waits", async () => {
    const [asker, other] = await Promise.all([signIn(SYNAPSE), signIn(SYNAPSE)]);
    const plain = (await call(asker, "POST", "/createRoom", dm(other))).body.room_id as string;
    expect((await ignore(other, [asker])).status).toBe(200);
    expect((await vouch(await friendTicket(localpart(asker), localpart(other)))).status).toBe(200);
    const ignored = (await call(asker, "POST", "/createRoom", dm(other))).body.room_id as string;
    await Bun.sleep(1000);
    const rooms = (await call(other, "GET", "/joined_rooms")).body.joined_rooms;
    expect(rooms).not.toContain(plain);
    expect(rooms).not.toContain(ignored);
  });

  test("only a fresh friend ticket of the API's key is taken", async () => {
    const [asker, friend] = await Promise.all([signIn(SYNAPSE), signIn(SYNAPSE)]);
    const ticket = await friendTicket(localpart(asker), localpart(friend));
    expect((await vouch(ticket)).status).toBe(200);
    expect((await vouch(ticket)).status).toBe(403);
    expect((await vouch(await serverTicket(localpart(asker)))).status).toBe(403);
  });
});

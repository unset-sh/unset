// The door's lookups through the internal API (modules/chat, libs/chat-server createDoorAskReader): a signed,
// single-use envelope from the door's key, naming a viewer and the reference of one of their live unset.sh sessions,
// gets what that viewer would get from GET /users/:actor/chat-contact, the same 404 bytes included, and anything else
// is door_refused. Its Log out of a browser ends that device of the member it names, with no live session needed.
import { describe, expect, test } from "bun:test";
import { signEnvelope } from "@unset-sh/chat-envelope";
import { createDoorAskReader } from "../../libs/chat-server/index.ts";
import type { ChatAccount, ChatAccountStore, Localpart } from "../../domains/chat/account.ts";
import type { MediaDeletion } from "../../domains/chat/media.ts";
import type { Did } from "../../domains/identity/index.ts";
import { sessionRef } from "../../domains/chat/ticket.ts";
import { createChat } from "../../modules/chat/service.ts";
import { internalApi } from "./internal-api.ts";
import { testDeps } from "./test-deps/index.ts";

const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const LOCAL = "e".repeat(24) as Localpart;
/** The viewer's one live unset.sh session; the door holds its reference from the ticket. */
const VIEWER_SESSION = "11111111-1111-4111-8111-111111111111";
const REF = await sessionRef(VIEWER_SESSION);
const SIGNED_IN = new Date("2026-12-03T09:00:00.000Z");

const memoryStore = (rows: Map<string, ChatAccount>): ChatAccountStore => ({
  find: async (did) => rows.get(did) ?? null,
  draw: async () => expect.unreachable(),
  markReady: async () => expect.unreachable(),
  close: async () => expect.unreachable(),
  reopen: async () => expect.unreachable(),
  readyLocalpart: async (did) => (rows.get(did)?.state === "ready" ? (rows.get(did)?.localpart ?? null) : null),
  readyOwner: async (localpart) =>
    ([...rows].find(([, row]) => row.localpart === localpart && row.state === "ready")?.[0] as Did | undefined) ?? null,
});

const VIEWER = "did:plc:cccccccccccccccccccccccc";
const PASSKEY = "p".repeat(22);
/** An assertion's shape as the chat page sends it; its signature is the checker's to judge. */
const assertion = (id: string) => ({
  id,
  rawId: id,
  type: "public-key",
  response: { clientDataJSON: "AA", authenticatorData: "AA", signature: "AA" },
  clientExtensionResults: {},
});
const DELETED = "did:plc:dddddddddddddddddddddddd" as Did;

describe("the door's lookups, POST /chat-door/contacts and /chat-door/names", () => {
  const setup = async (
    blocked = false,
    serverAnswers = true,
    friends?: boolean,
    newMember?: { readonly followedBack: boolean | "unreadable" },
    resetAt: Date | null = null,
  ) => {
    const door = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const stranger = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const burnt = new Set<string>();
    const asked: string[] = [];
    const ended: string[] = [];
    const flags = new Map<string, boolean>();
    const reported = new Map<string, string>();
    const vouched: string[] = [];
    const checked: string[] = [];
    const chat = createChat({
      viewerOf: async () => null,
      stepUp: async () => "no_session",
      accounts: memoryStore(
        new Map<string, ChatAccount>([
          [OTHER, { localpart: LOCAL, state: "ready" }],
          [DELETED, { localpart: "g".repeat(24) as Localpart, state: "deleted" }],
          ...(friends === undefined
            ? []
            : [[VIEWER, { localpart: "v".repeat(24) as Localpart, state: "ready" }] as const]),
        ]),
      ),
      ...(friends === undefined ? {} : { friends: async () => friends }),
      count: async () => null,
      server: {
        endDevice: async (localpart, deviceId) => (ended.push(`${localpart} ${deviceId}`), serverAnswers),
        forceResetTicket: async () => expect.unreachable(),
        deleteHistory: async () => expect.unreachable(),
        befriend: async (localpart, friend) => Boolean(vouched.push(`${localpart} ${friend}`)),
      },
      doorAsk: {
        read: createDoorAskReader({
          keys: new Map([["door", door.publicKey]]),
          burn: async (jti) => !burnt.has(jti) && Boolean(burnt.add(jti)),
        }),
        liveSessions: async (did) => (did === VIEWER ? [{ id: VIEWER_SESSION, createdAt: SIGNED_IN }] : []),
      },
      name: async (did) =>
        did === OTHER
          ? {
              name: "Other Member",
              handle: "other.example.com",
              official: false,
            }
          : null,
      doorPasskeys: {
        has: async (did) => flags.get(did) === true,
        set: async (did, has) => void flags.set(did, has),
      },
      unsetPasskeys: async (did, challenge, assertion) => {
        checked.push(`${did} ${challenge}`);
        return assertion.id === PASSKEY ? PASSKEY : null;
      },
      setups: {
        read: async () => expect.unreachable(),
        report: async (did, state) => void reported.set(did, state),
      },
      keyResets: {
        mark: async () => expect.unreachable(),
        resetAt: async (did) => (did === OTHER ? resetAt : null),
      },
    });
    const app = internalApi(
      testDeps({
        sessions: { current: async () => null },
        // Neither a block nor page privacy plays a part: a read here is recorded, and none is expected.
        graph: {
          ...testDeps().graph,
          safety: async (me, other) => (asked.push(`${me} ${other}`), { ok: true, value: { blocked, muted: false } }),
          side: async (me, other, kind) =>
            newMember?.followedBack === "unreadable"
              ? { ok: false, failure: "pds_unreachable" }
              : {
                  ok: true,
                  value:
                    me === OTHER && other === VIEWER && kind === "follow" && newMember?.followedBack
                      ? "accepted"
                      : "none",
                },
        },
        ...(newMember === undefined
          ? {}
          : {
              trust: {
                ...testDeps().trust,
                mayMessage: async (_did, followedBy) =>
                  followedBy().then(
                    (followed) => (followed ? "ok" : "limited"),
                    () => "unavailable",
                  ),
                newcomer: async (did) => did === OTHER,
              },
            }),
        chat,
      }),
    );
    const envelope = (fields: Record<string, string>, key = door.privateKey, kid = "door") =>
      signEnvelope(key, kid, {
        aud: "api",
        jti: crypto.randomUUID().replaceAll("-", ""),
        exp: Math.floor(Date.now() / 1000) + 30,
        ...fields,
      });
    const post = async (path: string, token: string, beside: object = {}) => {
      const response = await app.handle(
        new Request(`http://backend/chat-door/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ envelope: token, ...beside }),
        }),
      );
      return { status: response.status, body: await response.text() };
    };
    return {
      asked,
      ended,
      envelope,
      post,
      stranger,
      flags,
      reported,
      vouched,
      checked,
    };
  };

  test("a contact is answered for the viewer the envelope names, once", async () => {
    const { envelope, post } = await setup();
    const token = await envelope({
      cmd: "contact",
      viewer: VIEWER,
      sessionRef: REF,
      did: OTHER,
    });
    expect(await post("contacts", token)).toEqual({
      status: 200,
      body: JSON.stringify({ localpart: LOCAL, friend: false }),
    });
    expect((await post("contacts", token)).status).toBe(401);
  });

  test("a contact who is a friend both ways is vouched for to the homeserver, anyone else is not", async () => {
    for (const friends of [true, false]) {
      const { envelope, post, vouched } = await setup(false, true, friends);
      const token = await envelope({
        cmd: "contact",
        viewer: VIEWER,
        sessionRef: REF,
        did: OTHER,
      });
      expect((JSON.parse((await post("contacts", token)).body) as { friend: unknown }).friend).toBe(friends);
      expect(vouched).toEqual(friends ? [`${"v".repeat(24)} ${LOCAL}`] : []);
    }
  });

  test("a new member reaches only someone who follows them; anyone else is new_member_limit and is not vouched", async () => {
    const followed = await setup(false, true, true, { followedBack: true });
    const reached = await followed.post(
      "contacts",
      await followed.envelope({
        cmd: "contact",
        viewer: VIEWER,
        sessionRef: REF,
        did: OTHER,
      }),
    );
    expect(reached.status).toBe(200);
    const stranger = await setup(false, true, true, { followedBack: false });
    const refused = await stranger.post(
      "contacts",
      await stranger.envelope({
        cmd: "contact",
        viewer: VIEWER,
        sessionRef: REF,
        did: OTHER,
      }),
    );
    expect([refused.status, (JSON.parse(refused.body) as { code: unknown }).code]).toEqual([403, "new_member_limit"]);
    expect(stranger.vouched).toEqual([]);
    const unknown = await setup(false, true, true, {
      followedBack: "unreadable",
    });
    const unavailable = await unknown.post(
      "contacts",
      await unknown.envelope({
        cmd: "contact",
        viewer: VIEWER,
        sessionRef: REF,
        did: OTHER,
      }),
    );
    expect([unavailable.status, (JSON.parse(unavailable.body) as { code: unknown }).code]).toEqual([
      503,
      "trust_unavailable",
    ]);
  });

  test("a partner who is a new member is named as one", async () => {
    const { envelope, post } = await setup(false, true, undefined, {
      followedBack: true,
    });
    const name = await post(
      "names",
      await envelope({
        cmd: "name",
        viewer: VIEWER,
        sessionRef: REF,
        localpart: LOCAL,
      }),
    );
    expect(JSON.parse(name.body)).toEqual({
      name: "Other Member",
      handle: "other.example.com",
      official: false,
      newMember: true,
    });
  });

  test("a partner who reset their key in the last 30 days is named with when, and an older reset is not", async () => {
    const ask = async (daysAgo: number) => {
      const at = new Date(Date.now() - daysAgo * 86_400_000);
      const { envelope, post } = await setup(false, true, undefined, undefined, at);
      const name = await post(
        "names",
        await envelope({ cmd: "name", viewer: VIEWER, sessionRef: REF, localpart: LOCAL }),
      );
      return [at.toISOString(), (JSON.parse(name.body) as { keyResetAt?: string }).keyResetAt];
    };
    const [recent, told] = await ask(2);
    expect(told).toBe(recent);
    expect((await ask(31))[1]).toBeUndefined();
  });

  test("a viewer the door names without one of their live sessions is door_refused, and nothing is read", async () => {
    const { asked, envelope, post } = await setup();
    for (const [path, token] of [
      // Another member who never signed in through the door, with the reference the door holds for VIEWER.
      [
        "contacts",
        await envelope({
          cmd: "contact",
          viewer: OTHER,
          sessionRef: REF,
          did: OTHER,
        }),
      ],
      [
        "names",
        await envelope({
          cmd: "name",
          viewer: OTHER,
          sessionRef: REF,
          localpart: LOCAL,
        }),
      ],
      // VIEWER with a forged reference, or the reference of a session that has ended.
      [
        "contacts",
        await envelope({
          cmd: "contact",
          viewer: VIEWER,
          sessionRef: "f".repeat(43),
          did: OTHER,
        }),
      ],
      [
        "contacts",
        await envelope({
          cmd: "contact",
          viewer: VIEWER,
          sessionRef: await sessionRef("ended"),
          did: OTHER,
        }),
      ],
      // No reference at all, as the door sent before.
      ["contacts", await envelope({ cmd: "contact", viewer: VIEWER, did: OTHER })],
    ] as const) {
      const answer = await post(path, token);
      expect(answer.status).toBe(401);
      expect((JSON.parse(answer.body) as { code: unknown }).code).toBe("door_refused");
    }
    expect(asked).toEqual([]);
  });

  test("a viewer the member blocked gets their contact and name as anyone does, and no block is read", async () => {
    const { asked, envelope, post } = await setup(true);
    const contact = await post(
      "contacts",
      await envelope({
        cmd: "contact",
        viewer: VIEWER,
        sessionRef: REF,
        did: OTHER,
      }),
    );
    expect(contact).toEqual({
      status: 200,
      body: JSON.stringify({ localpart: LOCAL, friend: false }),
    });
    const name = await post(
      "names",
      await envelope({
        cmd: "name",
        viewer: VIEWER,
        sessionRef: REF,
        localpart: LOCAL,
      }),
    );
    expect(name).toEqual({
      status: 200,
      body: JSON.stringify({
        name: "Other Member",
        handle: "other.example.com",
        official: false,
      }),
    });
    expect(asked).toEqual([]);
  });

  test("another signer, another command, an extra field or a wrong audience is door_refused", async () => {
    const { envelope, post, stranger } = await setup();
    for (const token of [
      await envelope({ cmd: "contact", viewer: VIEWER, sessionRef: REF, did: OTHER }, stranger.privateKey),
      await envelope({
        cmd: "name",
        viewer: VIEWER,
        sessionRef: REF,
        did: OTHER,
      }),
      await envelope({
        cmd: "contact",
        viewer: VIEWER,
        sessionRef: REF,
        did: OTHER,
        localpart: LOCAL,
      }),
      await envelope({
        cmd: "contact",
        viewer: VIEWER,
        sessionRef: REF,
        did: OTHER,
        aud: "chat-server",
      }),
    ]) {
      const answer = await post("contacts", token);
      expect(answer.status).toBe(401);
      expect((JSON.parse(answer.body) as { code: unknown }).code).toBe("door_refused");
    }
  });

  test("a partner's public name by localpart; an unknown localpart is not_found", async () => {
    const { envelope, post } = await setup();
    const found = await post(
      "names",
      await envelope({
        cmd: "name",
        viewer: VIEWER,
        sessionRef: REF,
        localpart: LOCAL,
      }),
    );
    expect(found).toEqual({
      status: 200,
      body: JSON.stringify({
        name: "Other Member",
        handle: "other.example.com",
        official: false,
      }),
    });
    const unknown = await post(
      "names",
      await envelope({
        cmd: "name",
        viewer: VIEWER,
        sessionRef: REF,
        localpart: "f".repeat(24),
      }),
    );
    expect(unknown.status).toBe(404);
  });

  test("a Log out ends that device of the member the door names, once, even after their unset.sh session ended", async () => {
    const { ended, envelope, post } = await setup();
    const DEVICE = "ABCDEFGHIJ012345";
    const token = await envelope({
      cmd: "end_device",
      viewer: OTHER,
      sessionRef: REF,
      deviceId: DEVICE,
    });
    expect(await post("devices/end", token)).toEqual({
      status: 200,
      body: JSON.stringify({ ended: true }),
    });
    expect(ended).toEqual([`${LOCAL} ${DEVICE}`]);
    expect((await post("devices/end", token)).status).toBe(401);
    // A lookup's envelope does not end a device, nor a device id of another form.
    for (const refused of [
      await envelope({
        cmd: "contact",
        viewer: OTHER,
        sessionRef: REF,
        did: OTHER,
      }),
      await envelope({
        cmd: "end_device",
        viewer: OTHER,
        sessionRef: REF,
        deviceId: "abc",
      }),
    ]) {
      expect((await post("devices/end", refused)).status).toBe(401);
    }
    expect(ended).toHaveLength(1);
  });

  test("a member without a chat account or with a deleted one has nothing to end; the homeserver down is 503", async () => {
    const { ended, envelope, post } = await setup();
    for (const viewer of [VIEWER, DELETED]) {
      const token = await envelope({
        cmd: "end_device",
        viewer,
        sessionRef: REF,
        deviceId: "ABCDEFGHIJ012345",
      });
      expect((await post("devices/end", token)).status).toBe(200);
    }
    expect(ended).toEqual([]);
    const down = await setup(false, false);
    const token = await down.envelope({
      cmd: "end_device",
      viewer: OTHER,
      sessionRef: REF,
      deviceId: "ABCDEFGHIJ012345",
    });
    const answer = await down.post("devices/end", token);
    expect([answer.status, (JSON.parse(answer.body) as { code: unknown }).code]).toEqual([503, "chat_unavailable"]);
  });

  test("chat not configured is chat_unavailable", async () => {
    const app = internalApi(
      testDeps({
        chat: createChat({
          viewerOf: async () => null,
          stepUp: async () => "no_session",
          accounts: memoryStore(new Map()),
          count: async () => null,
        }),
      }),
    );
    const response = await app.handle(
      new Request("http://backend/chat-door/contacts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ envelope: "a.b" }),
      }),
    );
    expect(response.status).toBe(503);
  });

  test("the door's word on chat passkeys: yes only from a live session, no from any", async () => {
    const { envelope, post, flags } = await setup();
    const yes = await envelope({
      cmd: "passkeys",
      viewer: VIEWER,
      sessionRef: REF,
      has: "yes",
    });
    expect(await post("passkeys", yes)).toEqual({
      status: 200,
      body: JSON.stringify({ recorded: true }),
    });
    expect(flags.get(VIEWER)).toBe(true);
    const ended = await sessionRef("ended");
    const late = await envelope({
      cmd: "passkeys",
      viewer: VIEWER,
      sessionRef: ended,
      has: "yes",
    });
    expect((await post("passkeys", late)).status).toBe(401);
    const no = await envelope({
      cmd: "passkeys",
      viewer: VIEWER,
      sessionRef: ended,
      has: "no",
    });
    expect((await post("passkeys", no)).status).toBe(200);
    expect(flags.get(VIEWER)).toBe(false);
    const other = await envelope({
      cmd: "passkeys",
      viewer: VIEWER,
      sessionRef: REF,
      has: "maybe",
    });
    expect((await post("passkeys", other)).status).toBe(401);
  });

  test("an unset.sh passkey checked for the door: only from a live session, for the viewer and challenge it names", async () => {
    const { envelope, post, checked } = await setup();
    const challenge = "c".repeat(43);
    const ask = (sessionRef: string) =>
      envelope({
        cmd: "verify_passkey",
        viewer: VIEWER,
        sessionRef,
        challenge,
      });
    expect(
      await post("passkeys/verify", await ask(REF), {
        assertion: assertion(PASSKEY),
      }),
    ).toEqual({
      status: 200,
      body: JSON.stringify({ credentialId: PASSKEY }),
    });
    expect(checked).toEqual([`${VIEWER} ${challenge}`]);
    expect(
      (
        await post("passkeys/verify", await ask(REF), {
          assertion: assertion("q".repeat(22)),
        })
      ).status,
    ).toBe(401);
    const late = await ask(await sessionRef("ended"));
    expect((await post("passkeys/verify", late, { assertion: assertion(PASSKEY) })).status).toBe(401);
    const short = await envelope({
      cmd: "verify_passkey",
      viewer: VIEWER,
      sessionRef: REF,
      challenge: "c",
    });
    expect((await post("passkeys/verify", short, { assertion: assertion(PASSKEY) })).status).toBe(401);
    expect(checked).toHaveLength(2);
  });

  test("the door's report on a member's setup: only from a live session, only the two words it may say", async () => {
    const { envelope, post, reported } = await setup();
    const saved = await envelope({
      cmd: "setup",
      viewer: VIEWER,
      sessionRef: REF,
      state: "key_saved",
    });
    expect(await post("setup", saved)).toEqual({
      status: 200,
      body: JSON.stringify({ recorded: true }),
    });
    expect(reported.get(VIEWER)).toBe("key_saved");
    expect((await post("setup", saved)).status).toBe(401);
    const ended = await sessionRef("ended");
    const late = await envelope({
      cmd: "setup",
      viewer: VIEWER,
      sessionRef: ended,
      state: "needs_attention",
    });
    expect((await post("setup", late)).status).toBe(401);
    for (const state of ["ready", "not_started", "x"]) {
      const bad = await envelope({
        cmd: "setup",
        viewer: VIEWER,
        sessionRef: REF,
        state,
      });
      expect((await post("setup", bad)).status).toBe(401);
    }
    const passkeyWord = await envelope({
      cmd: "passkeys",
      viewer: VIEWER,
      sessionRef: REF,
      has: "yes",
    });
    expect((await post("setup", passkeyWord)).status).toBe(401);
    expect(reported.get(VIEWER)).toBe("key_saved");
  });
});

describe("a file the member's page deleted the message of, POST /chat-door/media/delete", () => {
  const MEDIA = "AbCdEfGhIjKlMnOpQrStUvWx";
  const setup = async (answer: MediaDeletion = "deleted") => {
    const door = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const deleted: string[] = [];
    const chat = createChat({
      viewerOf: async () => null,
      stepUp: async () => "no_session",
      accounts: memoryStore(new Map([[VIEWER, { localpart: LOCAL, state: "ready" }]])),
      count: async () => null,
      deleteMedia: async (localpart, media) => (deleted.push(`${localpart} ${media}`), answer),
      doorAsk: {
        read: createDoorAskReader({
          keys: new Map([["door", door.publicKey]]),
          burn: async () => true,
        }),
        liveSessions: async (did) => (did === VIEWER ? [{ id: VIEWER_SESSION, createdAt: SIGNED_IN }] : []),
      },
    });
    const app = internalApi(testDeps({ sessions: { current: async () => null }, chat }));
    const post = async (fields: Record<string, string>) => {
      const envelope = await signEnvelope(door.privateKey, "door", {
        aud: "api",
        jti: crypto.randomUUID().replaceAll("-", ""),
        exp: Math.floor(Date.now() / 1000) + 30,
        cmd: "delete_media",
        sessionRef: REF,
        mediaId: MEDIA,
        viewer: VIEWER,
        ...fields,
      });
      const response = await app.handle(
        new Request("http://backend/chat-door/media/delete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ envelope }),
        }),
      );
      return {
        status: response.status,
        code: ((await response.json()) as { code?: string }).code ?? null,
      };
    };
    return { deleted, post };
  };

  test("the member's own file goes, asked from their live session", async () => {
    const { deleted, post } = await setup();
    expect(await post({})).toEqual({ status: 200, code: null });
    expect(deleted).toEqual([`${LOCAL} ${MEDIA}`]);
  });

  test("another session, another member or a malformed id is door_refused, with nothing deleted", async () => {
    const { deleted, post } = await setup();
    for (const fields of [{ viewer: OTHER }, { sessionRef: "x".repeat(43) }, { mediaId: "../../../etc/passwd" }]) {
      expect(await post(fields)).toEqual({ status: 401, code: "door_refused" });
    }
    expect(deleted).toEqual([]);
  });

  test("another member's file is not_found, and the homeserver or bucket down is chat_unavailable", async () => {
    expect(await (await setup("not_yours")).post({})).toEqual({
      status: 404,
      code: "not_found",
    });
    expect(await (await setup("unavailable")).post({})).toEqual({
      status: 503,
      code: "chat_unavailable",
    });
  });
});

describe("block and report from chat, POST /chat-door/blocks and /chat-door/reports", () => {
  const setup = async () => {
    const door = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const blocked: string[] = [];
    const reports: { reporter: string; subject: unknown; reason: string; comment: string | undefined }[] = [];
    const chat = createChat({
      viewerOf: async () => null,
      stepUp: async () => "no_session",
      accounts: memoryStore(new Map([[OTHER, { localpart: LOCAL, state: "ready" }]])),
      count: async () => null,
      doorAsk: {
        read: createDoorAskReader({
          keys: new Map([["door", door.publicKey]]),
          burn: async () => true,
        }),
        liveSessions: async (did) => (did === VIEWER ? [{ id: VIEWER_SESSION, createdAt: SIGNED_IN }] : []),
      },
    });
    const app = internalApi(
      testDeps({
        chat,
        graph: {
          ...testDeps().graph,
          block: async (me, other) => (blocked.push(`${me} ${other}`), { ok: true, value: { waiting: false } }),
        },
        report: async (reporter, subject, reason, comment) => {
          reports.push({ reporter, subject, reason, comment });
          return { ok: true };
        },
      }),
    );
    const envelope = (fields: Record<string, string>) =>
      signEnvelope(door.privateKey, "door", {
        aud: "api",
        jti: crypto.randomUUID().replaceAll("-", ""),
        exp: Math.floor(Date.now() / 1000) + 30,
        ...fields,
      });
    const post = async (path: string, body: object) => {
      const response = await app.handle(
        new Request(`http://backend/chat-door/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      return {
        status: response.status,
        body: (await response.json()) as Record<string, unknown>,
      };
    };
    return { blocked, reports, envelope, post };
  };

  test("a block names the partner by localpart and blocks them as the viewer", async () => {
    const { blocked, envelope, post } = await setup();
    const token = await envelope({
      cmd: "block",
      viewer: VIEWER,
      sessionRef: REF,
      localpart: LOCAL,
    });
    expect(await post("blocks", { envelope: token })).toEqual({
      status: 200,
      body: { on: true },
    });
    expect(blocked).toEqual([`${VIEWER} ${OTHER}`]);
    const unknown = await envelope({
      cmd: "block",
      viewer: VIEWER,
      sessionRef: REF,
      localpart: "z".repeat(24),
    });
    expect((await post("blocks", { envelope: unknown })).status).toBe(404);
    const report = await envelope({
      cmd: "report",
      viewer: VIEWER,
      sessionRef: REF,
      localpart: LOCAL,
    });
    expect((await post("blocks", { envelope: report })).status).toBe(401);
    expect(blocked).toHaveLength(1);
  });

  test("a report files the reported DID with the decrypted text in the comment, labelled as the reporter's", async () => {
    const { reports, envelope, post } = await setup();
    const token = await envelope({
      cmd: "report",
      viewer: VIEWER,
      sessionRef: REF,
      localpart: LOCAL,
    });
    const answer = await post("reports", {
      envelope: token,
      reason: "harassment",
      message: { mine: false, at: 0, text: "the reported words" },
      earlier: [{ mine: true, at: 0, text: "hello" }],
    });
    expect(answer).toEqual({ status: 201, body: { reported: true } });
    expect(reports).toHaveLength(1);
    const [sent] = reports;
    expect(sent).toMatchObject({ reporter: VIEWER, subject: { kind: "account", did: OTHER }, reason: "harassment" });
    expect(sent?.comment).toBe(
      "Reported from chat: harassment.\n" +
        "Supplied by the reporter: their browser decrypted these messages; the server cannot confirm them.\n" +
        "Reported message (1970-01-01T00:00:00.000Z, reported member): the reported words\n" +
        "Earlier (1970-01-01T00:00:00.000Z, reporter): hello",
    );
  });

  test("a report cut to createReport's 2000 graphemes ends with the marker, and more than 5 earlier is refused", async () => {
    const { reports, envelope, post } = await setup();
    const line = { mine: false, at: 0, text: "👋🏽".repeat(1000) };
    const sign = () =>
      envelope({
        cmd: "report",
        viewer: VIEWER,
        sessionRef: REF,
        localpart: LOCAL,
      });
    expect(
      (
        await post("reports", {
          envelope: await sign(),
          reason: "spam",
          message: line,
          earlier: [line],
        })
      ).status,
    ).toBe(201);
    const comment = reports[0]?.comment ?? "";
    expect([...new Intl.Segmenter().segment(comment)]).toHaveLength(2000);
    expect(comment.endsWith("… [cut to fit]")).toBe(true);
    const six = Array.from({ length: 6 }, () => ({
      mine: true,
      at: 0,
      text: "x",
    }));
    expect(
      (
        await post("reports", {
          envelope: await sign(),
          reason: "spam",
          earlier: six,
        })
      ).status,
    ).toBe(422);
  });

  test("earlier messages without the reported one are refused, so none goes out unframed", async () => {
    const { reports, envelope, post } = await setup();
    const token = await envelope({
      cmd: "report",
      viewer: VIEWER,
      sessionRef: REF,
      localpart: LOCAL,
    });
    const earlier = [{ mine: false, at: 0, text: "anything" }];
    expect(await post("reports", { envelope: token, reason: "spam", earlier })).toMatchObject({ status: 400 });
    expect(reports).toEqual([]);
  });
});

describe("the member's key copy in their own space, POST /chat-door/space-copies[/status|/read]", () => {
  const setup = async (state: ChatAccount["state"] = "ready", historyDeletedAt: Date | null = null) => {
    const door = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const kept = new Map<string, Uint8Array>();
    const counts: number[] = [];
    const chat = createChat({
      viewerOf: async () => null,
      stepUp: async () => "no_session",
      accounts: memoryStore(new Map([[VIEWER, { localpart: "a".repeat(24) as Localpart, state }]])),
      count: async () => null,
      doorAsk: {
        read: createDoorAskReader({
          keys: new Map([["door", door.publicKey]]),
          burn: async () => true,
        }),
        liveSessions: async (did) => (did === VIEWER ? [{ id: VIEWER_SESSION, createdAt: SIGNED_IN }] : []),
      },
      spaceCopies: {
        status: async (did) => ({
          available: true,
          writable: true,
          savedAt: kept.has(did) ? "2026-12-03T12:00:00.000Z" : null,
          keyCount: counts.at(-1) ?? null,
        }),
        save: async (did, file, keyCount) => Boolean(kept.set(did, file).size + counts.push(keyCount)),
        read: async (did) => kept.get(did) ?? null,
        remove: async (did) => kept.delete(did) || true,
      },
      historyMarks: {
        mark: async () => expect.unreachable(),
        deletedAt: async () => historyDeletedAt,
      },
    });
    const app = internalApi(testDeps({ sessions: { current: async () => null }, chat }));
    const envelope = (fields: Record<string, string>) =>
      signEnvelope(door.privateKey, "door", {
        aud: "api",
        jti: crypto.randomUUID().replaceAll("-", ""),
        exp: Math.floor(Date.now() / 1000) + 30,
        cmd: "space_copy",
        viewer: VIEWER,
        sessionRef: REF,
        ...fields,
      });
    const post = async (path: string, body: Record<string, string | number>) => {
      const response = await app.handle(
        new Request(`http://backend/chat-door/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      return {
        status: response.status,
        body: (await response.json()) as Record<string, unknown>,
      };
    };
    return { kept, envelope, post };
  };

  test("the viewer's copy is saved, said to be there, and read back as it was sent", async () => {
    const { kept, envelope, post } = await setup();
    expect(
      await post("space-copies/status", {
        envelope: await envelope({ op: "status" }),
      }),
    ).toEqual({
      status: 200,
      body: { available: true, writable: true, savedAt: null, keyCount: null },
    });
    expect(
      (
        await post("space-copies/read", {
          envelope: await envelope({ op: "read" }),
        })
      ).status,
    ).toBe(404);
    const file = Buffer.from('{"v":1}').toString("base64url");
    expect(
      await post("space-copies", {
        envelope: await envelope({ op: "save" }),
        file,
        keyCount: 7,
      }),
    ).toEqual({
      status: 200,
      body: { saved: true },
    });
    expect(new TextDecoder().decode(kept.get(VIEWER))).toBe('{"v":1}');
    expect(
      await post("space-copies/read", {
        envelope: await envelope({ op: "read" }),
      }),
    ).toEqual({
      status: 200,
      body: { file },
    });
    expect(
      (
        await post("space-copies/status", {
          envelope: await envelope({ op: "status" }),
        })
      ).body,
    ).toMatchObject({
      savedAt: "2026-12-03T12:00:00.000Z",
      keyCount: 7,
    });
  });

  test("after an erase, or a history deletion since the session began, no copy is written and none is offered", async () => {
    const file = "AAAA";
    for (const [state, deletedAt] of [
      ["deleted", null],
      ["ready", new Date(SIGNED_IN.getTime() + 1000)],
    ] as const) {
      const { kept, envelope, post } = await setup(state, deletedAt);
      expect(
        (
          await post("space-copies/status", {
            envelope: await envelope({ op: "status" }),
          })
        ).body.writable,
      ).toBe(false);
      expect(
        (
          await post("space-copies", {
            envelope: await envelope({ op: "save" }),
            file,
            keyCount: 1,
          })
        ).status,
      ).toBe(401);
      expect(kept.size).toBe(0);
    }
    const before = await setup("ready", new Date(SIGNED_IN.getTime() - 1000));
    expect(
      (
        await before.post("space-copies", {
          envelope: await before.envelope({ op: "save" }),
          file,
          keyCount: 1,
        })
      ).status,
    ).toBe(200);
  });

  test("another op, another member or no live session is door_refused; a file that is not base64url is refused", async () => {
    const { kept, envelope, post } = await setup();
    const file = "AAAA";
    const keyCount = 1;
    expect(
      (
        await post("space-copies", {
          envelope: await envelope({ op: "read" }),
          file,
          keyCount,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await post("space-copies/read", {
          envelope: await envelope({ op: "save" }),
        })
      ).status,
    ).toBe(401);
    const other = await envelope({ op: "save", viewer: OTHER });
    expect((await post("space-copies", { envelope: other, file, keyCount })).status).toBe(401);
    const stale = await envelope({ op: "save", sessionRef: "f".repeat(43) });
    expect((await post("space-copies", { envelope: stale, file, keyCount })).status).toBe(401);
    const bad = await envelope({ op: "save" });
    expect((await post("space-copies", { envelope: bad, file: "a+b/", keyCount })).status).toBe(422);
    const negative = await envelope({ op: "save" });
    expect((await post("space-copies", { envelope: negative, file, keyCount: -1 })).status).toBe(422);
    expect(kept.size).toBe(0);
  });

  test("a copy past 5 MiB is refused", async () => {
    const { kept, envelope, post } = await setup();
    const big = "A".repeat(Math.ceil((5 * 1024 * 1024 * 4) / 3) + 1);
    const save = await envelope({ op: "save" });
    expect((await post("space-copies", { envelope: save, file: big, keyCount: 1 })).status).toBe(422);
    expect(kept.size).toBe(0);
  });
});

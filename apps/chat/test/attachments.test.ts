// Photos and files, end to end, headless against Synapse and RustFS from the root compose.yaml's `chat` profile
// (deploy/services/synapse/README.md, "Run it"), on the page's own matrix/ adapter and matrix-js-sdk's real Rust crypto,
// its store in memory as in two-members.test.ts. A sends a photo and a PDF; B downloads, decrypts and checks both;
// the bucket holds only ciphertext, read with Synapse's own key. Deleting a message, or the whole history, deletes the
// objects through the API's own adapters (the door's deleteMedia stands in for apps/chat-door, which asks the API).
// Each key reaches only what its policy names. Needs SYNAPSE_URL and RUSTFS_URL; it fails, not skips, without them.
// Not part of `bun run check`.
import { afterAll, expect, test } from "bun:test";
import { S3Client } from "bun";
import { createChatServer, createTicketSigner, ERASE_KID } from "../../api/src/adapters/chat-server/index.ts";
import { createMediaBucket } from "../../api/src/adapters/media-bucket/index.ts";
import type { Localpart, MediaId } from "../../api/src/domains/chat/account.ts";
import { createDeleteChatMedia } from "../../api/src/domains/chat/media.ts";
import { stripMetadata } from "@unset-sh/picture-metadata";
import {
  API_KEY,
  doorArchive,
  ERASE_KEY,
  newDeviceId,
  newLocalpart,
  signIn as ticketSignIn,
} from "../../chat-server-policy/test/ticket.ts";
import type { ChatState } from "../src/core/chat.ts";
import type { ConversationId, Conversations, ConversationView } from "../src/core/conversations.ts";
import { fileOf } from "../src/matrix/attachments.ts";
import { type Chat, chatClient, openChat } from "../src/matrix/client.ts";
import { refusedCalls, watchMatrix } from "./matrix-calls.ts";

const SYNAPSE = process.env.SYNAPSE_URL ?? "";
const RUSTFS = process.env.RUSTFS_URL ?? "";
if (SYNAPSE === "" || RUSTFS === "")
  throw new Error("SYNAPSE_URL and RUSTFS_URL are required: see deploy/services/synapse/README.md");
const SERVER = process.env.SERVER_NAME ?? "unset.test";
const STEP_MS = 30_000;
// Synapse's key to its bucket in the root compose.yaml.
const bucket = new S3Client({
  endpoint: RUSTFS,
  bucket: "synapse-media",
  region: "us-east-1",
  accessKeyId: "local-only-synapse-media",
  secretAccessKey: "local-only-synapse-media-secret",
});

const S3 = { endpoint: RUSTFS, region: "us-east-1" } as const;
// The API's delete-only key in the root compose.yaml, and the RustFS root key, which made both.
const DELETER = {
  accessKeyId: "local-only-synapse-media-deleter",
  secretAccessKey: "local-only-synapse-media-deleter-secret",
};
const secret = (value: string) =>
  ({ reveal: () => value }) as unknown as Parameters<typeof createMediaBucket>[0]["accessKeyId"];
// What the API does for the door's delete_media ask and for "Delete my message history" (apps/api modules/chat).
const deleteChatMedia = createDeleteChatMedia(
  createChatServer({
    origin: SYNAPSE,
    fetch: (input, init) => fetch(input, init),
    sign: createTicketSigner(API_KEY),
    signErase: createTicketSigner(ERASE_KEY, ERASE_KID),
  }),
  createMediaBucket({
    endpoint: RUSTFS,
    accessKeyId: secret(DELETER.accessKeyId),
    secretAccessKey: secret(DELETER.secretAccessKey),
    fetch: (input, init) => fetch(input, init),
  }),
);
const keyOf = (media: string) => `local_content/${media.slice(0, 2)}/${media.slice(2, 4)}/${media.slice(4)}`;
const localOf = (userId: string) => userId.slice(1, userId.indexOf(":")) as Localpart;

// eslint-disable-next-line no-console -- the SDK and the Rust crypto log every request and room key at these levels.
console.debug = console.info = () => undefined;

const chats: Chat[] = [];
afterAll(() => {
  for (const chat of chats) chat.stop();
});

async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>, ms = STEP_MS): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(50);
  }
}

/** A new member's first browser, set up with a generated recovery key; its conversations and its access token. */
async function member() {
  const localpart = newLocalpart() as Localpart;
  const userId = `@${localpart}:${SERVER}`;
  const signedIn = await ticketSignIn(SYNAPSE, localpart, newDeviceId());
  let state: ChatState = { kind: "signing_in" };
  let client: ReturnType<typeof chatClient> | undefined;
  const chat = await openChat(
    {
      accessToken: signedIn.token,
      userId,
      deviceId: signedIn.deviceId,
      expiresAtMs: Date.now() + 3_600_000,
      storageKey: crypto.getRandomValues(new Uint8Array(32)),
      newDevice: true,
    },
    {
      baseUrl: SYNAPSE,
      takenOver: new AbortController().signal,
      onState: (next) => (state = next),
      onSignedOut: () => (state = { kind: "error", code: "session_refused" }),
      door: {
        claim: () => Promise.resolve("claimed"),
        release: () => Promise.resolve(),
        interrupted: () => Promise.resolve(),
        archive: () => doorArchive(SYNAPSE, localpart),
        restart: () => undefined,
        lost: () => undefined,
        pushKey: () => Promise.resolve(null),
        logOut: () => Promise.resolve(true),
        names: () => Promise.resolve(null),
        deleteMedia: async (mediaId) => (await deleteChatMedia(localpart, mediaId as MediaId)) === "deleted",
        block: () => Promise.resolve(false),
        report: () => Promise.resolve("failed"),
      },
      openWith: null,
      seen: () => true,
    },
    (session, baseUrl, own) => {
      const made = chatClient(session, baseUrl, own);
      client = made;
      watchMatrix(made);
      const init = made.initRustCrypto.bind(made);
      made.initRustCrypto = (options) => init({ ...options, useIndexedDB: false });
      return made;
    },
  );
  chats.push(chat);
  const reached = <K extends ChatState["kind"]>(kind: K) =>
    until(
      `${userId} reaches ${kind}`,
      () => {
        if (state.kind === "error") throw new Error(`${userId}: error ${state.code}`);
        return state.kind === kind ? (state as Extract<ChatState, { kind: K }>) : undefined;
      },
      60_000,
    );
  (await reached("save_key")).save();
  const ready = await reached("ready");
  if (client === undefined) throw new Error("no client");
  return { userId, localpart, client, conversations: ready.conversations };
}

async function viewUntil(
  conversations: Conversations,
  id: ConversationId,
  what: string,
  done: (v: ConversationView) => boolean,
) {
  let match: ConversationView | undefined;
  const stop = conversations.watch(id, (view) => {
    if (view !== null && match === undefined && done(view)) match = view;
  });
  try {
    return await until(what, () => match);
  } finally {
    stop();
  }
}

const text = (value: string) => Uint8Array.from(value, (char) => char.charCodeAt(0));
const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.byteLength);
  new DataView(out.buffer).setUint32(0, data.byteLength);
  out.set(text(type), 4);
  out.set(data, 8);
  return out;
};
/** A PNG that says where it was taken, in a tEXt chunk. */
const photo = Uint8Array.from([
  ...text("\x89PNG\r\n\x1a\n"),
  ...chunk("IHDR", text("header-13-byt")),
  ...chunk("tEXt", text("GPS\x0051.5N 0.1W")),
  ...chunk("IDAT", crypto.getRandomValues(new Uint8Array(4096))),
  ...chunk("IEND", new Uint8Array()),
]);
const pdf = Uint8Array.from([
  ...text("%PDF-1.4\n"),
  ...crypto.getRandomValues(new Uint8Array(200_000)),
  ...text("\n%%EOF\n"),
]);
const contains = (haystack: Uint8Array, needle: Uint8Array) => Buffer.from(haystack).includes(Buffer.from(needle));

test("A sends a photo and a PDF; B decrypts and checks both; the bucket holds only ciphertext", async () => {
  const alice = await member();
  const bob = await member();
  const id = await alice.conversations.start(bob.userId);
  if (id === null) throw new Error("start returned null");
  await until("B sees the request", () => bob.conversations.accept(id).then((ok) => ok || undefined));
  await viewUntil(alice.conversations, id, "A can write", (v) => v.composer === "on");

  expect(await alice.conversations.sendFile(id, new File([photo], "beach.png", { type: "image/png" }))).toBe("started");
  expect(await alice.conversations.sendFile(id, new File([pdf], "plan.pdf", { type: "application/pdf" }))).toBe(
    "started",
  );
  // Past 25 MiB nothing is read or sent.
  const huge = new File([new Uint8Array(25 * 1024 * 1024 + 1)], "huge.bin");
  expect(await alice.conversations.sendFile(id, huge)).toBe("too_large");

  const seen = await viewUntil(bob.conversations, id, "B sees both files", (v) =>
    ["beach.png", "plan.pdf"].every((name) => v.messages.some((m) => m.kind === "file" && m.name === name)),
  );
  const fileNamed = (name: string) => {
    const found = seen.messages.find((m) => m.kind === "file" && m.name === name);
    if (found?.kind !== "file") throw new Error(`no ${name}`);
    return found;
  };
  expect(fileNamed("beach.png")).toMatchObject({ image: true, mine: false });
  expect(fileNamed("plan.pdf")).toMatchObject({ image: false, size: pdf.byteLength });

  const stripped = stripMetadata(photo);
  if (!stripped.ok) throw new Error("the fixture does not strip");
  const gotPhoto = await bob.conversations.openFile(id, fileNamed("beach.png").id);
  expect(gotPhoto?.type).toBe("image/png");
  const photoBytes = new Uint8Array((await gotPhoto?.arrayBuffer()) ?? new ArrayBuffer(0));
  expect(photoBytes).toEqual(stripped.bytes);
  expect(contains(photoBytes, text("51.5N"))).toBe(false);
  const gotPdf = await bob.conversations.openFile(id, fileNamed("plan.pdf").id);
  expect(gotPdf?.type).toBe("application/octet-stream");
  expect(new Uint8Array((await gotPdf?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(pdf);

  // The objects Synapse stored are the ciphertext: neither file, nor a run of either, is in them.
  for (const [name, plain] of [
    ["beach.png", stripped.bytes],
    ["plan.pdf", pdf],
  ] as const) {
    const event = bob.client
      .getRoom(id)
      ?.getLiveTimeline()
      .getEvents()
      .find((e) => e.getId() === fileNamed(name).id);
    const content = event?.getContent();
    expect(content?.url).toBeUndefined();
    const media = /^mxc:\/\/[^/]+\/(.+)$/u.exec(fileOf(content ?? {})?.url ?? "")?.[1] ?? "";
    const stored = await bucket
      .file(`local_content/${media.slice(0, 2)}/${media.slice(2, 4)}/${media.slice(4)}`)
      .bytes();
    expect(stored.byteLength).toBe(plain.byteLength);
    expect(Buffer.from(stored).equals(Buffer.from(plain))).toBe(false);
    expect(contains(stored, plain.subarray(0, 64))).toBe(false);
    expect(contains(stored, plain.subarray(plain.byteLength - 64))).toBe(false);
  }

  // A file whose ciphertext does not match its hash is refused: the event's hash swapped for another file's.
  const pdfEvent = bob.client
    .getRoom(id)
    ?.getLiveTimeline()
    .getEvents()
    .find((e) => e.getId() === fileNamed("plan.pdf").id);
  const photoEvent = bob.client
    .getRoom(id)
    ?.getLiveTimeline()
    .getEvents()
    .find((e) => e.getId() === fileNamed("beach.png").id);
  const pdfFile = fileOf(pdfEvent?.getContent() ?? {});
  const photoFile = fileOf(photoEvent?.getContent() ?? {});
  if (pdfFile === null || photoFile === null) throw new Error("no file blocks");
  // fileOf hands back the event's own block, so this changes what openFile reads.
  pdfFile.hashes = photoFile.hashes;
  expect(await bob.conversations.openFile(id, fileNamed("plan.pdf").id)).toBeNull();
}, 180_000);

/** Two members in an accepted conversation. */
async function talking() {
  const alice = await member();
  const bob = await member();
  const id = await alice.conversations.start(bob.userId);
  if (id === null) throw new Error("start returned null");
  await until("B sees the request", () => bob.conversations.accept(id).then((ok) => ok || undefined));
  await viewUntil(alice.conversations, id, "A can write", (v) => v.composer === "on");
  return { alice, bob, id };
}

/** `name`'s message in `who`'s view once it is sent, with its upload's media id. */
async function sentFile(who: Awaited<ReturnType<typeof member>>, id: ConversationId, name: string) {
  const view = await viewUntil(who.conversations, id, `${name} is sent`, (v) =>
    v.messages.some((m) => m.kind === "file" && m.name === name && m.id.startsWith("$")),
  );
  const message = view.messages.find((m) => m.kind === "file" && m.name === name && m.id.startsWith("$"));
  if (message === undefined) throw new Error(`no ${name}`);
  const event = who.client
    .getRoom(id)
    ?.getLiveTimeline()
    .getEvents()
    .find((e) => e.getId() === message.id);
  const media = /^mxc:\/\/[^/]+\/(.+)$/u.exec(fileOf(event?.getContent() ?? {})?.url ?? "")?.[1] ?? "";
  return { messageId: message.id, media };
}

test("A deletes a message with a photo: its object leaves the bucket and B can no longer download it", async () => {
  const { alice, bob, id } = await talking();
  expect(await alice.conversations.sendFile(id, new File([photo], "beach.png", { type: "image/png" }))).toBe("started");
  const sent = await sentFile(alice, id, "beach.png");
  const seen = await sentFile(bob, id, "beach.png");
  expect(await bucket.file(keyOf(sent.media)).exists()).toBe(true);
  expect(await bob.conversations.openFile(id, seen.messageId)).not.toBeNull();
  // B cannot delete A's file: the module refuses another member's upload, and the object stays.
  expect(await deleteChatMedia(bob.localpart, sent.media as MediaId)).toBe("not_yours");
  expect(await bucket.file(keyOf(sent.media)).exists()).toBe(true);

  expect(await alice.conversations.remove(id, sent.messageId)).toBe(true);
  expect(await bucket.file(keyOf(sent.media)).exists()).toBe(false);
  const download = await fetch(`${SYNAPSE}/_matrix/client/v1/media/download/${SERVER}/${sent.media}`, {
    headers: { authorization: `Bearer ${bob.client.getAccessToken()}` },
  });
  expect(download.status).toBe(404);
  await download.body?.cancel();
}, 180_000);

test("Delete my message history deletes every file A sent, and none of B's", async () => {
  const { alice, bob, id } = await talking();
  for (const name of ["one.pdf", "two.pdf"]) {
    expect(await alice.conversations.sendFile(id, new File([pdf], name))).toBe("started");
  }
  expect(await bob.conversations.sendFile(id, new File([pdf], "bobs.pdf"))).toBe("started");
  const mine = [await sentFile(alice, id, "one.pdf"), await sentFile(alice, id, "two.pdf")];
  const theirs = await sentFile(bob, id, "bobs.pdf");
  for (const { media } of [...mine, theirs]) expect(await bucket.file(keyOf(media)).exists()).toBe(true);

  expect(await deleteChatMedia(alice.localpart, "all")).toBe("deleted");
  for (const { media } of mine) expect(await bucket.file(keyOf(media)).exists()).toBe(false);
  expect(await bucket.file(keyOf(theirs.media)).exists()).toBe(true);
  // Again: nothing left, and nothing else touched.
  expect(await deleteChatMedia(alice.localpart, "all")).toBe("deleted");
  expect(await bucket.file(keyOf(theirs.media)).exists()).toBe(true);
}, 180_000);

test("each RustFS key reaches only what its policy names", async () => {
  const status = async (client: S3Client, key: string, method: "GET" | "PUT" | "DELETE") => {
    const response = await fetch(client.presign(key, { method, expiresIn: 60 }), {
      method,
      ...(method === "PUT" ? { body: "probe" } : {}),
    });
    await response.body?.cancel();
    return response.status;
  };
  const synapse = (name: string) =>
    new S3Client({
      ...S3,
      bucket: name,
      accessKeyId: "local-only-synapse-media",
      secretAccessKey: "local-only-synapse-media-secret",
    });
  const deleter = (name: string) => new S3Client({ ...S3, bucket: name, ...DELETER });
  const key = `local_content/zz/zz/${crypto.randomUUID().replaceAll("-", "")}`;
  // Synapse's: writes and reads its bucket, deletes nothing, and never another bucket.
  expect(await status(synapse("synapse-media"), key, "PUT")).toBe(200);
  expect(await status(synapse("synapse-media"), key, "GET")).toBe(200);
  expect(await status(synapse("synapse-media"), key, "DELETE")).toBe(403);
  expect(await status(synapse("unset"), "probe", "GET")).toBe(403);
  expect(await status(synapse("unset"), "probe", "PUT")).toBe(403);
  // The API's: deletes under local_content/ and nothing else.
  expect(await status(deleter("synapse-media"), key, "GET")).toBe(403);
  expect(await status(deleter("synapse-media"), `${key}-new`, "PUT")).toBe(403);
  expect(await status(deleter("synapse-media"), "elsewhere/probe", "DELETE")).toBe(403);
  expect(await status(deleter("unset"), key, "DELETE")).toBe(403);
  expect(await status(deleter("synapse-media"), key, "DELETE")).toBe(204);
  expect(await status(synapse("synapse-media"), key, "GET")).toBe(404);
  // Neither is an admin.
  for (const [user, password] of [
    ["local-only-synapse-media", "local-only-synapse-media-secret"],
    [DELETER.accessKeyId, DELETER.secretAccessKey],
  ]) {
    const admin = Bun.spawnSync([
      "curl",
      "-sS",
      "-o",
      "/dev/null",
      "-w",
      "%{http_code}",
      "--user",
      `${user}:${password}`,
      "--aws-sigv4",
      "aws:amz:us-east-1:s3",
      `${RUSTFS}/rustfs/admin/v3/list-users`,
    ]);
    expect(admin.stdout.toString()).toBe("403");
  }
});

// Every call the page made here is one the edge lets through (deploy/services/synapse/client-allowlist.json).
afterAll(() => expect(refusedCalls()).toEqual([]));

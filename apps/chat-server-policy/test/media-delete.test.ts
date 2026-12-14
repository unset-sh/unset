// The module's media deletion (unset_chat_policy/media_delete.py), black-box against the root compose.yaml's `chat`
// profile with SYNAPSE_URL: the API's erase key lists and deletes a member's own uploads, and nothing else passes.
import { expect, test } from "bun:test";
import { signEnvelope } from "../../../packages/chat-envelope/src/index.ts";
import { API_KEY, DOOR_KEY, ERASE_KEY, eraseTicket, newLocalpart, signIn } from "./ticket.ts";

const SYNAPSE = process.env.SYNAPSE_URL ?? "";
if (SYNAPSE === "")
  throw new Error("media-delete.test.ts needs Synapse: set SYNAPSE_URL (root compose.yaml, profile chat)");

const mediaTicket = (localpart: string, cmd: string, media: string, key = ERASE_KEY, kid = ERASE_KEY.kid) =>
  signEnvelope(key.key, kid, {
    aud: "chat-server",
    jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
    exp: Math.floor(Date.now() / 1000) + 60,
    localpart,
    cmd,
    media,
  });
async function ask(body: unknown) {
  const res = await fetch(`${SYNAPSE}/_synapse/client/unset/media/delete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}
const run = async (localpart: string, cmd: string, media: string) =>
  ask({ ticket: await mediaTicket(localpart, cmd, media) });

async function uploader() {
  const localpart = newLocalpart();
  const { token } = await signIn(SYNAPSE, localpart);
  const upload = async () => {
    const res = await fetch(`${SYNAPSE}/_matrix/media/v3/upload`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" },
      body: crypto.getRandomValues(new Uint8Array(1024)),
    });
    return ((await res.json()) as { content_uri: string }).content_uri.split("/").at(-1) ?? "";
  };
  const download = async (media: string) => {
    const res = await fetch(`${SYNAPSE}/_matrix/client/v1/media/download/unset.test/${media}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    await res.body?.cancel();
    return res.status;
  };
  return { localpart, upload, download };
}
const keyOf = (media: string) => `local_content/${media.slice(0, 2)}/${media.slice(2, 4)}/${media.slice(4)}`;

test("a member's own uploads are listed with their keys, then deleted: rows gone, downloads 404", async () => {
  const a = await uploader();
  const [one, two] = [await a.upload(), await a.upload()];
  const listed = await run(a.localpart, "list_media", "*");
  expect(listed.status).toBe(200);
  const byId = (x: { media_id: string }, y: { media_id: string }) => (x.media_id < y.media_id ? -1 : 1);
  expect((listed.body.media as { media_id: string }[]).toSorted(byId)).toEqual(
    [one, two].map((m) => ({ media_id: m, key: keyOf(m) })).toSorted(byId),
  );
  expect((await run(a.localpart, "list_media", one)).body).toEqual({ media: [{ media_id: one, key: keyOf(one) }] });
  expect(await run(a.localpart, "delete_media", `${one} ${two}`)).toEqual({
    status: 200,
    body: { deleted: [one, two] },
  });
  expect(await a.download(one)).toBe(404);
  expect(await a.download(two)).toBe(404);
  expect(await run(a.localpart, "list_media", "*")).toEqual({ status: 200, body: { media: [] } });
  // Already gone is no error: a retry lists and deletes nothing.
  expect(await run(a.localpart, "delete_media", one)).toEqual({ status: 200, body: { deleted: [] } });
});

test("another member's upload refuses the whole ticket, and stays", async () => {
  const a = await uploader();
  const b = await uploader();
  const mine = await a.upload();
  const theirs = await b.upload();
  for (const cmd of ["list_media", "delete_media"]) {
    expect((await run(a.localpart, cmd, theirs)).status).toBe(403);
    expect((await run(a.localpart, cmd, `${mine} ${theirs}`)).status).toBe(403);
  }
  expect(await b.download(theirs)).toBe(200);
  expect(await a.download(mine)).toBe(200);
});

test("anything but the erase key's media ticket, used once, is refused", async () => {
  const a = await uploader();
  const media = await a.upload();
  const ticket = await mediaTicket(a.localpart, "list_media", media);
  expect((await ask({ ticket })).status).toBe(200);
  for (const body of [
    { ticket },
    { ticket: await mediaTicket(a.localpart, "list_media", media, API_KEY, API_KEY.kid) },
    { ticket: await mediaTicket(a.localpart, "list_media", media, DOOR_KEY, DOOR_KEY.kid) },
    { ticket: await mediaTicket(a.localpart, "list_media", media, API_KEY, ERASE_KEY.kid) },
    { ticket: await eraseTicket(a.localpart) },
    { ticket: await mediaTicket(a.localpart, "delete_media", "*") },
    { ticket: await mediaTicket(a.localpart, "drop_media", media) },
    { ticket: await mediaTicket(a.localpart, "delete_media", "../../../../etc/passwd") },
    { ticket: await mediaTicket(a.localpart, "delete_media", `${media}/x`) },
    { ticket: await mediaTicket(a.localpart, "delete_media", media), extra: true },
    {},
  ]) {
    expect((await ask(body)).status).toBe(403);
  }
  expect(await a.download(media)).toBe(200);
});

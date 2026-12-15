// Synapse's media repository as homeserver.yaml sets it, black-box against the root compose.yaml's `chat` profile
// (Synapse and RustFS) with SYNAPSE_URL: uploads of at most 25 MiB, kept in the bucket, downloads only with a token,
// no thumbnails and no legacy unauthenticated paths (Matrix client-server API v1.18, "Content repository").
import { beforeAll, expect, test } from "bun:test";
import { signIn } from "./ticket.ts";

const SYNAPSE = process.env.SYNAPSE_URL ?? "";
if (SYNAPSE === "") throw new Error("media.test.ts needs Synapse: set SYNAPSE_URL (root compose.yaml, profile chat)");
const MAX = 25 * 1024 * 1024;

let token: string;
const auth = () => ({ authorization: `Bearer ${token}` });
const upload = (body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = auth()) =>
  fetch(`${SYNAPSE}/_matrix/media/v3/upload`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/octet-stream" },
    body,
  });
const mediaPath = (mxc: string) => mxc.slice("mxc://".length);

beforeAll(async () => {
  token = (await signIn(SYNAPSE)).token;
});

test("an upload is kept and downloads again only with a token", async () => {
  const body = crypto.getRandomValues(new Uint8Array(64 * 1024));
  const sent = await upload(body);
  expect(sent.status).toBe(200);
  const { content_uri: mxc } = (await sent.json()) as { content_uri: string };
  expect(mxc).toStartWith("mxc://");
  const url = `${SYNAPSE}/_matrix/client/v1/media/download/${mediaPath(mxc)}`;
  const got = await fetch(url, { headers: auth() });
  expect(got.status).toBe(200);
  expect(new Uint8Array(await got.arrayBuffer())).toEqual(body);
  expect((await fetch(url)).status).toBe(401);
  // Authenticated media: the legacy path serves nothing uploaded since.
  expect((await fetch(`${SYNAPSE}/_matrix/media/v3/download/${mediaPath(mxc)}`)).status).toBe(404);
});

test("no upload without a token, and none past 25 MiB", async () => {
  expect((await upload(new Uint8Array(16), {})).status).toBe(401);
  expect((await upload(new Uint8Array(MAX))).status).toBe(200);
  // Synapse closes the connection on a Content-Length past its limit (http/site.py) before any answer.
  const over = await upload(new Uint8Array(MAX + 1)).catch(() => null);
  expect(over === null || over.status === 413).toBe(true);
});

test("no thumbnail is made, even of an image", async () => {
  // A 1x1 PNG.
  const png = Uint8Array.fromBase64(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  );
  const sent = await fetch(`${SYNAPSE}/_matrix/media/v3/upload`, {
    method: "POST",
    headers: { ...auth(), "content-type": "image/png" },
    body: png,
  });
  const { content_uri: mxc } = (await sent.json()) as { content_uri: string };
  const thumbnail = await fetch(
    `${SYNAPSE}/_matrix/client/v1/media/thumbnail/${mediaPath(mxc)}?width=32&height=32&method=scale`,
    { headers: auth() },
  );
  expect(thumbnail.status).not.toBe(200);
});

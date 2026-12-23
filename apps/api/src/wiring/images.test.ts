import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../shared/identity/index.ts";
import { DEFAULT_STYLE } from "../shared/documents/style.ts";
import { didDocument, identityOver, plcAnswering } from "../libs/atproto/identity.fake.ts";
import type { NetGuard } from "../libs/egress/index.ts";
import { internalApi } from "../app.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { wireImages } from "./images.ts";

const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const FOLLOWER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const OZONE = "did:plc:cccccccccccccccccccccccc";
const RKEY = "3jzfcijpj2z2i";
const VERSION = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
const FILE = new Uint8Array([82, 73, 70, 70]);

/** The status `viewer` gets for a picture in the owner's space, on a card both are shown, under Ozone's `labels`. */
async function picture(viewer: Did, labels: readonly string[] | "down"): Promise<number> {
  const guard = {
    request: async () => {
      if (labels === "down") throw new Error("no answer");
      const body = { labels: labels.map((val) => ({ src: OZONE, uri: OWNER, val, cts: "2026-12-01T12:00:00.000Z" })) };
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode(JSON.stringify(body)),
      };
    },
  } as unknown as NetGuard;
  const { privateImages } = wireImages({
    config: { WEB_ORIGIN: "https://unset.example", OZONE_URL: "http://ozone:3000", OZONE_DID: OZONE } as never,
    log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
    guard,
    identity: identityOver({ fetch: plcAnswering(() => undefined) }),
    pdsCall: (async () => ({ kind: "ok", value: { bytes: FILE, pixels: { width: 1, height: 1 } } })) as never,
    valkey: undefined,
  });
  const image = { image: { uri: `at://${OWNER}/sh.unset.embed.image/${RKEY}`, cid: VERSION }, alt: "" };
  const base = testDeps();
  const app = internalApi(
    testDeps({
      graph: {
        ...base.graph,
        safety: async () => ({ ok: true, value: { blocked: false, muted: false } }),
        side: async () => ({ ok: true, value: "none" }),
      },
      sessions: { current: async () => ({ did: viewer, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" },
      libraryImages: { read: async () => ({ ok: false, reason: "not_found" }) },
      privateImages,
      publicProfiles: {
        read: async () => ({
          ok: true,
          profile: { did: OWNER, handle: "owner.test" },
          cards: [],
          visibility: "public",
          style: DEFAULT_STYLE,
        }),
      },
      privatePages: { read: async () => ({ ok: true, cards: [{ type: "image", image } as never], listed: [] }) },
    }),
  );
  return (await app.handle(new Request(`http://backend/users/${OWNER}/images/${RKEY}/${VERSION}`))).status;
}

test("a private card's picture is served to others only once the picture check clears it", async () => {
  expect(await picture(FOLLOWER, [])).toBe(200);
  expect(await picture(FOLLOWER, ["!takedown"])).toBe(404);
  expect(await picture(FOLLOWER, "down")).toBe(503);
});

test("the owner sees their own private picture whatever the check says", async () => {
  expect(await picture(OWNER, ["!takedown"])).toBe(200);
  expect(await picture(OWNER, "down")).toBe(200);
});

describe("an avatar in another format", () => {
  const PNG = new TextEncoder().encode("\x89PNG\r\n\x1a\nfake");
  const PNG_CID = "bafkreihq2ouapkad4vx6yblobxr3mjbx3xn2mpvrnbhgbkjuegpkcf7zzq";
  const WEBP = new TextEncoder().encode("RIFF\x04\x00\x00\x00WEBP");
  /** What the network and the worker answer now, and how often the worker converted. */
  const now = { avatar: true, labels: [] as string[], conversions: 0, busy: false, uploads: 0 };
  beforeEach(() => void Object.assign(now, { avatar: true, labels: [], conversions: 0, busy: false, uploads: 0 }));
  const worker = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      now.conversions += 1;
      if (!request.headers.has("picture-reading")) now.uploads += 1;
      await Bun.sleep(20);
      if (now.busy) return Response.json({ code: "busy" }, { status: 503 });
      const headers = {
        "image-width": "1",
        "image-height": "1",
        "picture-pdq": "0".repeat(64),
        "picture-pdq-quality": "0",
      };
      return new Response(WEBP, { headers });
    },
  });
  afterAll(() => worker.stop(true));

  const network = {
    request: async (_policy: unknown, { url }: { url: string }) => {
      const { host, pathname } = new URL(url);
      const json = (body: unknown) => ({
        status: 200,
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode(JSON.stringify(body)),
      });
      if (host === "ozone:3000") {
        const cts = "2026-12-01T12:00:00.000Z";
        return json({ labels: now.labels.map((val) => ({ src: OZONE, uri: OWNER, val, cts })) });
      }
      if (pathname.endsWith("getBlob")) return { status: 200, headers: { "content-type": "image/png" }, body: PNG };
      const avatar = { $type: "blob", ref: { $link: PNG_CID }, mimeType: "image/png", size: PNG.length };
      const value = { $type: "sh.unset.actor.profile", ...(now.avatar ? { avatar } : {}) };
      return json({ uri: `at://${OWNER}/sh.unset.actor.profile/self`, cid: VERSION, value });
    },
  } as unknown as NetGuard;
  const reader = () => {
    const { libraryImages } = wireImages({
      config: {
        WEB_ORIGIN: "https://unset.example",
        OZONE_URL: "http://ozone:3000",
        OZONE_DID: OZONE,
        IMAGE_WORKER_URL: `http://127.0.0.1:${worker.port}`,
        IMAGE_WORKER_TIMEOUT_MS: 5_000,
      } as never,
      log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
      guard: network,
      identity: identityOver({ fetch: plcAnswering(() => didDocument(OWNER, "https://pds.test")) }),
      pdsCall: () => Promise.reject(new Error("not used")),
      valkey: undefined,
    });
    return () => libraryImages.readAvatar(OWNER, undefined);
  };

  test("is converted once for reads at the same time and after", async () => {
    const read = reader();
    const together = await Promise.all([read(), read(), read()]);
    for (const answer of [...together, await read()]) expect(answer).toEqual({ ok: true, bytes: WEBP });
    expect([now.conversions, now.uploads]).toEqual([1, 0]);
  });

  test("is gone as soon as its owner removes it or moderators label it", async () => {
    const read = reader();
    expect((await read()).ok).toBe(true);
    now.labels = ["!takedown"];
    expect(await read()).toEqual({ ok: false, reason: "not_found" });
    now.labels = [];
    now.avatar = false;
    expect(await read()).toEqual({ ok: false, reason: "not_found" });
  });

  test("is tried again after the worker was busy", async () => {
    const read = reader();
    now.busy = true;
    expect(await read()).toEqual({ ok: false, reason: "unavailable" });
    now.busy = false;
    expect((await read()).ok).toBe(true);
  });
});

import { expect, test } from "bun:test";
import type { Did } from "../domains/identity/index.ts";
import { DEFAULT_STYLE } from "../domains/profile/style.ts";
import type { NetGuard } from "../libs/egress/index.ts";
import { internalApi } from "../server/http/internal-api.ts";
import { testDeps } from "../server/http/test-deps/index.ts";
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
    plcUrl: new URL("https://plc.test"),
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
      privatePages: { read: async () => ({ ok: true, cards: [{ type: "image", image } as never] }) },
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

// GET /users/:actor/profile is public. The resolver's handle string is returned as-is, including handle.invalid.
import { describe, expect, test } from "bun:test";
import { internalApi } from "../../server/internal-api.ts";
import { testDeps } from "../../server/test-deps.ts";
import type { PublicCard } from "../../domains/profile/public-page.ts";
import type { PublicProfilesPort } from "./service.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

const get = (actor: string, read: PublicProfilesPort["read"]) =>
  internalApi(testDeps({ publicProfiles: { read } })).handle(new Request(`http://backend/users/${actor}/profile`));

describe("GET /users/:actor/profile", () => {
  test("returns the resolver profile with no session", async () => {
    const response = await get(DID, async () => ({
      ok: true,
      profile: { did: DID, handle: "handle.invalid", displayName: "Ada" },
      documents: [],
      cards: [],
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      did: DID,
      handle: "handle.invalid",
      displayName: "Ada",
      documents: [],
      cards: [],
    });
  });

  test("returns the markdown documents in order, as source text", async () => {
    const response = await get(DID, async () => ({
      ok: true,
      profile: { did: DID, handle: "ada.example.com", description: "Writes about coasts." },
      documents: [{ text: "# First" }, { text: "Second, with *emphasis*." }],
      cards: [],
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      did: DID,
      handle: "ada.example.com",
      description: "Writes about coasts.",
      documents: [{ text: "# First" }, { text: "Second, with *emphasis*." }],
      cards: [],
    });
  });

  test("returns every card kind by kind, in order, with its layout and surface", async () => {
    const image = { image: { uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2a`, cid: "bafy" }, alt: "A shoreline" };
    const cards: PublicCard[] = [
      { kind: "text", layout: { x: 0, y: 0, w: 2, h: 2 }, text: "# First", images: [image] },
      {
        kind: "pictures",
        surface: "outlined",
        images: [{ ...image, crop: { aspect: "1:1", x: 0, y: 0, width: 5000, height: 5000 } }],
        show: "mosaic",
      },
      {
        kind: "links",
        surface: "plain",
        title: "Elsewhere",
        show: "icons",
        items: [{ uri: "https://a.example", icon: "github" }],
      },
      {
        kind: "contact",
        heading: "Say hello",
        buttons: [
          { type: "link", uri: "https://cal.example", preset: "book-call" },
          { type: "email", address: "ada@example.com", label: "Write" },
        ],
      },
      { kind: "code", surface: "outlined", fileName: "a.css", language: "css", text: "a { color: red }" },
      { kind: "projects", show: "titles", items: [{ title: "A talk", tag: "2026", uri: "https://t.example", image }] },
      { kind: "skills", items: ["Svelte", "Elysia"] },
      {
        kind: "article",
        uri: "https://blog.example/a",
        title: "On coasts",
        cover: image,
        publishedAt: "2026-11-30T10:00:00Z",
      },
    ];
    const response = await get(DID, async () => ({
      ok: true,
      profile: { did: DID, handle: "ada.example.com" },
      documents: [{ text: "# First", layout: { x: 0, y: 0, w: 2, h: 2 } }],
      cards,
    }));
    expect(response.status).toBe(200);
    expect(((await response.json()) as { cards: unknown }).cards).toEqual(cards);
  });

  test("an unknown actor and a missing record are the same not_found", async () => {
    const response = await get("nope.example", async () => ({ ok: false, reason: "not_found" }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      type: "about:blank",
      title: "Not Found",
      status: 404,
      code: "not_found",
    });
  });

  test("a lookup that cannot finish is 503 and not a missing profile", async () => {
    const response = await get(DID, async () => ({ ok: false, reason: "unavailable" }));
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe("pds_unreachable");
  });

  test("an actor longer than a DID can be is refused before any lookup", async () => {
    let reads = 0;
    const response = await get("a".repeat(2049), async () => {
      reads += 1;
      return { ok: false, reason: "not_found" };
    });
    expect(response.status).toBe(422);
    expect(reads).toBe(0);
  });

  test("a page or card the PDS refused is 502 failed", async () => {
    const response = await get(DID, async () => ({ ok: false, reason: "failed" }));
    expect(response.status).toBe(502);
    expect(((await response.json()) as { code: string }).code).toBe("failed");
  });
});

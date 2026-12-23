// POST /me/link-previews: a signed-in member's article address, read once by the server for a card.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../shared/identity/index.ts";
import { internalApi } from "../../../app.ts";
import { testDeps, WEB_ORIGIN } from "../../../app-tests/test-deps/index.ts";
import type { LinkPreviewPort } from "./contracts.ts";
import { cut } from "./index.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

const post = (body: unknown) =>
  new Request("http://backend/me/link-previews", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: WEB_ORIGIN,
      cookie: "s=1",
    },
    body: JSON.stringify(body),
  });

function api(linkPreview: LinkPreviewPort, signedIn = true) {
  const asked: string[] = [];
  const app = internalApi(
    testDeps({
      sessions: {
        current: async () => (signedIn ? { did: DID, expiresAt: new Date() } : null),
      },
      authorizer: { may: async () => "allow" },
      linkPreview: (uri) => {
        asked.push(uri);
        return linkPreview(uri);
      },
    }),
  );
  return { app, asked };
}

describe("/me/link-previews", () => {
  test("answers what the page names, cut to the card's limits, with the picture as base64", async () => {
    const { app } = api(async () => ({
      ok: true,
      preview: {
        title: "t".repeat(250),
        description: "A walk.",
        picture: { type: "image/png", bytes: new Uint8Array([1, 2, 3]) },
      },
    }));
    const response = await app.handle(post({ uri: "https://news.example/a" }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect([...new Intl.Segmenter().segment(String(body.title))].length).toBe(200);
    expect(body).toMatchObject({
      description: "A walk.",
      picture: { type: "image/png", data: "AQID" },
    });
  });

  test("an address that is not https is never fetched", async () => {
    const { app, asked } = api(async () => ({ ok: true, preview: {} }));
    for (const uri of ["http://news.example/a", "ftp://x.example/", "not a url"]) {
      const response = await app.handle(post({ uri }));
      expect(response.status).toBe(502);
      expect(((await response.json()) as { code: string }).code).toBe("link_unreadable");
    }
    expect(asked).toEqual([]);
  });

  test("an unreadable page is 502 and an unreachable one 503", async () => {
    const unreadable = api(async () => ({
      ok: false,
      reason: "unreadable",
    })).app;
    expect((await unreadable.handle(post({ uri: "https://x.example/" }))).status).toBe(502);
    const unavailable = api(async () => ({
      ok: false,
      reason: "unavailable",
    })).app;
    expect((await unavailable.handle(post({ uri: "https://x.example/" }))).status).toBe(503);
  });

  test("no session is refused before anything is fetched", async () => {
    const { app, asked } = api(async () => ({ ok: true, preview: {} }), false);
    expect((await app.handle(post({ uri: "https://x.example/" }))).status).toBe(401);
    expect(asked).toEqual([]);
  });

  test("cut keeps short text and ends long text with an ellipsis", () => {
    expect(cut("short", 10)).toBe("short");
    expect(cut("abcdef", 4)).toBe("abc…");
    expect(cut("", 4)).toBeUndefined();
  });
});

// POST /me/link-previews: a signed-in member's article address, read once by the server for a card.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../shared/identity/index.ts";
import { internalApi } from "../../../app.ts";
import { testDeps, WEB_ORIGIN } from "../../../app-tests/test-deps/index.ts";
import type { LinkPreviewPort } from "./contracts.ts";
import { createPreviewPlaces, cut, PREVIEWS_AT_ONCE } from "./index.ts";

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
      linkPreview: (uri, signal) => {
        asked.push(uri);
        return linkPreview(uri, signal);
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
    expect(cut("short", { graphemes: 10, units: 100 })).toBe("short");
    expect(cut("abcdef", { graphemes: 4, units: 100 })).toBe("abc…");
    expect(cut("abcdef", { graphemes: 100, units: 4 })).toHaveLength(3);
    expect(cut("", { graphemes: 4, units: 100 })).toBeUndefined();
  });

  test("one endless character is no title, and the rest of the preview stays", async () => {
    const { app } = api(async () => ({
      ok: true,
      preview: { title: `a${"\u0301".repeat(100_000)}`, description: "A walk." },
    }));
    const response = await app.handle(post({ uri: "https://news.example/a" }));
    expect(await response.json()).toEqual({ description: "A walk." });
  });
});

describe("previews at once", () => {
  /** The API with a member per letter, whose reads end when the test says so. */
  function waiting(waitMs: number) {
    const reading: { readonly signal: AbortSignal; readonly end: () => void }[] = [];
    let more = () => {};
    const app = internalApi(
      testDeps({
        sessions: {
          current: async (headers) => ({
            did: `did:plc:${(headers.get("x-member") ?? "").repeat(24)}` as Did,
            expiresAt: new Date(),
          }),
        },
        authorizer: { may: async () => "allow" },
        linkPreview: (_uri, signal) =>
          new Promise((resolve) => {
            reading.push({ signal, end: () => resolve({ ok: true, preview: { title: "Tide" } }) });
            more();
          }),
      }),
      undefined,
      undefined,
      createPreviewPlaces(waitMs),
    );
    const send = (member: string, signal?: AbortSignal) => {
      const request = post({ uri: "https://news.example/a" });
      request.headers.set("x-member", member);
      return Promise.resolve(app.handle(signal === undefined ? request : new Request(request, { signal })));
    };
    const running = async (count: number) => {
      while (reading.length < count) await new Promise<void>((next) => (more = next));
    };
    return { send, reading, running };
  }
  const saidOf = async (response: Response) => [response.status, ((await response.json()) as { code?: string }).code];
  const members = "abcdefghijklmnopqrstuvwxyz".slice(0, PREVIEWS_AT_ONCE).split("");

  test("a member's second is told busy while their first is still read, and nobody else's is", async () => {
    const { send, reading, running } = waiting(60_000);
    const first = send("a");
    await running(1);
    expect(await saidOf(await send("a"))).toEqual([503, "busy"]);
    const other = send("b");
    await running(2);
    for (const { end } of reading) end();
    expect([(await first).status, (await other).status]).toEqual([200, 200]);
    const again = send("a");
    await running(3);
    reading[2]?.end();
    expect((await again).status).toBe(200);
  });

  test("past as many as the API reads at once, one waits its turn, and is told busy when none comes", async () => {
    const { send, reading, running } = waiting(50);
    const held = members.map((member) => send(member));
    await running(PREVIEWS_AT_ONCE);
    expect(await saidOf(await send("y"))).toEqual([503, "busy"]);
    expect(reading).toHaveLength(PREVIEWS_AT_ONCE);
    const next = send("z");
    reading[0]?.end();
    await running(PREVIEWS_AT_ONCE + 1);
    for (const { end } of reading) end();
    expect((await Promise.all([...held, next])).map(({ status }) => status)).toEqual([...members, "z"].map(() => 200));
  });

  test("a member who leaves ends the read", async () => {
    const { send, reading, running } = waiting(60_000);
    const leaving = new AbortController();
    const left = send("a", leaving.signal);
    await running(1);
    expect(reading[0]?.signal.aborted).toBe(false);
    leaving.abort();
    expect(reading[0]?.signal.aborted).toBe(true);
    reading[0]?.end();
    await left;
  });
});

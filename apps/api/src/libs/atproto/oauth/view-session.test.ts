// A view's session over the library's own class, so that an update that asks for its credentials another way, or takes
// them from elsewhere, fails here.
import { expect, test } from "bun:test";
import { OAuthSession, type TokenSet } from "@atproto/oauth-client";
import { JoseKey } from "@atproto/jwk-jose";
import { inChangeTime } from "../../../shared/change-time.ts";
import { viewSession } from "./view-session.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const [HOME, ELSEWHERE] = ["https://pds.dev", "https://elsewhere.dev"];
const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1_000).toISOString();
const setOf = (token: string, seconds: number, aud = HOME) =>
  ({
    iss: HOME,
    sub: DID,
    aud,
    scope: "atproto",
    token_type: "DPoP",
    access_token: token,
    expires_at: inSeconds(seconds),
  }) as unknown as TokenSet;

/** The library's session: what it asked its own store for, and what it sent, with which token. */
async function library(answer: (token: string | null) => Response = () => new Response("{}")) {
  const [asked, sent]: [unknown[], string[]] = [[], []];
  const server = {
    dpopKey: await JoseKey.generate(["ES256"]),
    serverMetadata: { dpop_signing_alg_values_supported: ["ES256"] },
    dpopNonces: { get: () => undefined, set: () => undefined },
    runtime: { sha256: async (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("base64url") },
  };
  const getter = {
    getSession: async (_did: string, refresh: unknown) => {
      asked.push(refresh);
      return { tokenSet: setOf("new", 3_600, ELSEWHERE) };
    },
  };
  const fetch = async (request: Request) => {
    const token = request.headers.get("authorization");
    sent.push(`${new URL(request.url).origin} ${token}`);
    return answer(token);
  };
  const session = new OAuthSession(server as never, DID, getter as never, fetch as never);
  return { session, asked, sent };
}
const used = (tokenSet: TokenSet) => () => ({ version: "1", value: { tokenSet } });

test("a read goes out with the credentials of the view, and the library asks its store for none", async () => {
  const { session, asked, sent } = await library();
  const view = viewSession(session, {
    used: used(setOf("held", 3_600)),
    stillStored: async () => true,
    moved: () => false,
  });
  expect((await view.fetchHandler("/xrpc/any")).status).toBe(200);
  expect([asked, sent]).toEqual([[], [`${HOME} DPoP held`]]);
});

test("the library is asked for no credentials once Postgres' answer comes after the time is over", async () => {
  const { session, asked, sent } = await library();
  const view = viewSession(session, {
    used: used(setOf("held", 3_600)),
    stillStored: async () => {
      await Bun.sleep(30);
      return false;
    },
    moved: () => false,
  });
  await expect(inChangeTime(() => view.fetchHandler("/xrpc/any"), 10)).rejects.toThrow();
  expect([asked, sent]).toEqual([[], []]);
});

test("the library renews the credentials the server refuses, and sends the read again with the new ones", async () => {
  const refused = () =>
    new Response("{}", { status: 401, headers: { "www-authenticate": 'DPoP error="invalid_token"' } });
  const { session, asked, sent } = await library((token) => (token === "DPoP held" ? refused() : new Response("{}")));
  const view = viewSession(session, {
    used: used(setOf("held", 3_600)),
    stillStored: async () => true,
    moved: () => false,
  });
  expect((await view.fetchHandler("/xrpc/any")).status).toBe(200);
  expect([asked, sent]).toEqual([[true], [`${HOME} DPoP held`, `${ELSEWHERE} DPoP new`]]);
});

test.each(["the member is known to have moved", "the credentials are about to end"])(
  "nothing goes out with the old credentials when, while Postgres is asked, %s",
  async (what) => {
    const { session, asked, sent } = await library();
    const tokenSet = setOf("held", 3_600);
    let moved = false;
    const view = viewSession(session, {
      used: used(tokenSet),
      stillStored: async () => {
        await Bun.sleep(1);
        if (what.startsWith("the member")) moved = true;
        // As if the wait had taken them from 41 seconds before their end to 39.
        else Object.assign(tokenSet, { expires_at: inSeconds(39) });
        return true;
      },
      moved: () => moved,
    });
    await view.fetchHandler("/xrpc/any");
    expect([asked, sent]).toEqual([["auto"], [`${ELSEWHERE} DPoP new`]]);
  },
);

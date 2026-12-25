// Test support: one copy of the API as two members see it, for the tests of what someone still gets after access was
// ended. Sessions, permissions, locks and rows are real, in Postgres; the caller brings the members' data servers, in
// memory (access-removal.integration.test.ts) or real (access-removal.check.ts).
import { createPublicPages } from "../shared/authz/public-page.ts";
import { createGraph, type GraphPorts } from "../modules/graph/graph.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import type { Did } from "../shared/identity/index.ts";
import { AUDIENCE_SPACES } from "../shared/records/audience.ts";
import type { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import { didDocument, online, plcAnswering } from "../libs/atproto/identity.fake.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import type { Sessions } from "../libs/auth/index.ts";
import type { Fetch } from "../libs/egress/library-fetch.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createPostgresAuthorizer, createStandings } from "../libs/postgres/authorizer.ts";
import { LockNamespace, lockOn } from "../libs/postgres/lock.ts";
import { createPictureServers } from "../libs/postgres/picture-servers.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { createLogger } from "../shared/log/index.ts";
import { internalApi } from "../app.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });

const directory = plcAnswering((did) => didDocument(did, "https://pds.test"));
/** The members' public servers, which serve their accounts; every record is in the index or a space. */
const publicServers: Fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  return url.pathname === "/xrpc/com.atproto.sync.getRepoStatus"
    ? Promise.resolve(Response.json({ did: url.searchParams.get("did"), active: true }))
    : directory(input, init);
};

export type RemovalApiOptions = {
  readonly ports: GraphPorts;
  readonly pool: Pool;
  readonly lockPool: Pool;
  readonly sessions: Sessions;
  /** Each member's bearer token. */
  readonly tokens: ReadonlyMap<Did, string>;
  readonly owner: Did;
  readonly reader: Did;
  readonly audiencePages: ReturnType<typeof createAudiencePages>;
  readonly picture: { readonly rkey: string; readonly cid: string };
  readonly pictureRead: () => Promise<unknown>;
};

export function removalApi(options: RemovalApiOptions) {
  const { ports, pool, lockPool, sessions, tokens, owner, reader, audiencePages, picture, pictureRead } = options;
  const graph = createGraph({
    ...ports,
    serialize: (did, work) => lockOn({ pool: lockPool, log }, LockNamespace.graph)(did, work),
  });
  const authorizer = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
  const app = internalApi(
    testDeps({
      sessions: { current: (headers) => sessions.current(headers) },
      authorizer,
      publicPages: createPublicPages({ authorizer, standings: createStandings(pool, 2_000) }),
      publicProfiles: createPublicProfiles(
        online({
          index: createAppviewIndex(pool),
          covers: () => true,
          narrowings: createPageNarrowings(pool),
          fetch: publicServers,
        }),
      ),
      discoverability: { get: () => Promise.resolve({ searchEngines: false, aiSearch: false } as never) },
      narrowings: createPageNarrowings(pool),
      pictureServers: createPictureServers(pool, () => Promise.resolve(true)),
      // The owner's page lists the card of each audience's space, by the audience's name; none is for signed-in members.
      privatePages: {
        read: (did) => {
          const listed = Object.keys(AUDIENCE_SPACES).map((level) => ({
            uri: `at://${did}/${CARD_COLLECTION}/${level}`,
            rkey: level,
            visibility: level,
          }));
          return Promise.resolve({ ok: true, cards: [], listed });
        },
      },
      audiencePages,
      // The picture is on a card for an audience, so its file is in the owner's private space and nowhere else.
      libraryImages: {
        read: () => Promise.resolve({ ok: false, reason: "not_found" }),
        readStored: () => Promise.resolve({ ok: false, reason: "not_found" }),
        readAvatar: () => Promise.resolve({ ok: true, bytes: new Uint8Array([1]) }),
      } as never,
      privateImages: {
        read: async () => {
          await pictureRead();
          return { ok: true, bytes: new Uint8Array([1]) };
        },
      } as never,
      graph,
      trust: {
        ...testDeps().trust,
        allow: () => Promise.resolve("unlimited"),
        newcomer: () => Promise.resolve(false),
      } as never,
    }),
  );
  const send = async (as: Did, method: string, path: string, body?: object) => {
    const response = await app.handle(
      new Request(`http://backend${path}`, {
        method,
        headers: {
          authorization: `Bearer ${tokens.get(as)}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const json = response.headers.get("content-type")?.includes("json") === true;
    return { status: response.status, body: json ? ((await response.json()) as Record<string, unknown>) : {} };
  };
  return {
    graph,
    send,
    /** What the cards the reader is shown on the owner's page say of their pictures. */
    shown: async () => {
      const { status, body } = await send(reader, "GET", `/users/${owner}/profile`);
      if (status !== 200) return status;
      return (body.cards as { images: { alt: string }[] }[]).map(({ images }) => images[0]?.alt);
    },
    picture: async () => (await send(reader, "GET", `/users/${owner}/images/${picture.rkey}/${picture.cid}`)).status,
  };
}

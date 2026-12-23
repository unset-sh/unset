import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import { createTabImages } from "./tab-images.ts";
import { GET_SPACE_BLOB } from "./tabs.ts";
import { LIST_RECORDS, tabSpace } from "./tabs.ts";

const HOST = "did:web:groups.unset.test";
const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const RKEY = "3jzfcijpj2z2i";
const VERSION = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
const WEBP = new TextEncoder().encode(
  "RIFF8\x00\x00\x00WEBPVP8X\n\x00\x00\x00\x04\x00\x00\x00\x00\x00\x00\x00\x00\x00VP8L\x06\x00\x00\x00pixelsXMP \x0b\x00\x00\x00<x>Jane</x>\x00",
);
const WEBP_CID = "bafkreih4j5i765zcp45qgcgt4eprrhjytufkk6xtshmulofcf7tju7dlum";

type Tab = "public" | "members" | "admins";
const uriIn = (tab: Tab) => `${tabSpace(GROUP, tab)}/${GROUP}/sh.unset.embed.image/${RKEY}`;
const record = (tab: Tab, repo: string = GROUP) => ({
  uri: uriIn(tab),
  repo,
  cid: VERSION,
  value: {
    $type: "sh.unset.embed.image",
    image: { $type: "blob", ref: { $link: WEBP_CID }, mimeType: "image/webp", size: WEBP.length },
    aspectRatio: { width: 1, height: 1 },
    createdAt: "2026-12-01T12:00:00.000Z",
  },
});

type Host = { records?: (tab: Tab) => Response; file?: (tab: Tab) => Response };

function images(host: Host = {}) {
  const asked: { lxm: string; tab: Tab; auth: string | null; query: URLSearchParams }[] = [];
  const pdsCall = (async (_ctx, did, op) => {
    expect(did).toBe(ME);
    const agent = {
      com: {
        atproto: {
          server: {
            getServiceAuth: async (params: { aud: string; lxm: string }) => ({
              data: { token: `member-${params.aud}-${params.lxm}` },
            }),
          },
        },
      },
    };
    return { kind: "ok", value: await op(agent as never, undefined as never) };
  }) as PdsCall;
  const identity = {
    signServiceJwt: async ({ aud, lxm }: { aud: string; lxm: string }) => `unset-${aud}-${lxm}`,
  } as unknown as ServiceIdentity;
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const lxm = url.pathname.slice("/xrpc/".length);
    const tab = (url.searchParams.get("space") ?? "").split("/").at(-1) as Tab;
    asked.push({ lxm, tab, auth: new Headers(init?.headers).get("authorization"), query: url.searchParams });
    if (lxm === LIST_RECORDS) return host.records?.(tab) ?? Response.json({ records: [record(tab)] });
    expect(lxm).toBe(GET_SPACE_BLOB);
    return host.file?.(tab) ?? new Response(WEBP);
  };
  const read = createTabImages({
    url: new URL("https://groups.unset.test"),
    did: HOST,
    identity,
    pdsCall,
    fetch,
    fileFetch: fetch,
  });
  return { read, asked };
}

const notHere = () => Response.json({ records: [] });

describe("a community tab's picture", () => {
  test("a Public picture is read as unset, by its URI, and its file comes from the host without metadata", async () => {
    const { read, asked } = images();
    const shown = await read(GROUP, RKEY, VERSION, undefined);
    expect(shown.ok).toBe(true);
    if (shown.ok) expect(new TextDecoder().decode(shown.bytes)).not.toContain("Jane");
    expect(asked.map(({ lxm, auth }) => [lxm, auth])).toEqual([
      [LIST_RECORDS, `Bearer unset-${HOST}-${LIST_RECORDS}`],
      [GET_SPACE_BLOB, `Bearer unset-${HOST}-${GET_SPACE_BLOB}`],
    ]);
    expect(asked[0]?.query.get("uri")).toBe(uriIn("public"));
    expect(Object.fromEntries(asked[1]?.query ?? [])).toEqual({
      group: GROUP,
      space: tabSpace(GROUP, "public"),
      repo: GROUP,
      cid: WEBP_CID,
    });
  });

  test("a Members picture is read as the viewer, and a visitor is never asked about", async () => {
    const host = { records: (tab: Tab) => (tab === "public" ? notHere() : Response.json({ records: [record(tab)] })) };
    expect(await images(host).read(GROUP, RKEY, VERSION, undefined)).toEqual({ ok: false, reason: "not_found" });
    const { read, asked } = images(host);
    expect((await read(GROUP, RKEY, VERSION, ME)).ok).toBe(true);
    expect(asked.filter(({ tab }) => tab === "members").map(({ auth }) => auth)).toEqual([
      `Bearer member-${HOST}-${LIST_RECORDS}`,
      `Bearer member-${HOST}-${GET_SPACE_BLOB}`,
    ]);
  });

  test("an Admins picture is read as the viewer after Public and Members", async () => {
    const host = {
      records: (tab: Tab) => (tab === "admins" ? Response.json({ records: [record(tab)] }) : notHere()),
    };
    const { read, asked } = images(host);
    expect((await read(GROUP, RKEY, VERSION, ME)).ok).toBe(true);
    expect(asked.map(({ lxm, tab }) => [lxm, tab])).toEqual([
      [LIST_RECORDS, "public"],
      [LIST_RECORDS, "members"],
      [LIST_RECORDS, "admins"],
      [GET_SPACE_BLOB, "admins"],
    ]);
    expect(asked.at(-1)?.auth).toBe(`Bearer member-${HOST}-${GET_SPACE_BLOB}`);
  });

  test("a viewer the host does not let read Members is not_found", async () => {
    const { read } = images({
      records: (tab) => (tab === "public" ? notHere() : Response.json({ error: "NotAuthorized" }, { status: 401 })),
    });
    expect(await read(GROUP, RKEY, VERSION, ME)).toEqual({ ok: false, reason: "not_found" });
  });

  test("a member taken off the community gets no Members picture, from the next ask or from the file itself", async () => {
    let member = true;
    const refused = () => Response.json({ error: "NotAuthorized" }, { status: 401 });
    const { read, asked } = images({
      records: (tab) => (tab === "members" && member ? Response.json({ records: [record(tab)] }) : notHere()),
      file: () => (member ? new Response(WEBP) : refused()),
    });
    expect((await read(GROUP, RKEY, VERSION, ME)).ok).toBe(true);
    member = false;
    expect(await read(GROUP, RKEY, VERSION, ME)).toEqual({ ok: false, reason: "not_found" });
    expect(asked.filter(({ lxm }) => lxm === GET_SPACE_BLOB)).toHaveLength(1);
    const between = images({
      records: (tab) => (tab === "members" ? Response.json({ records: [record(tab)] }) : notHere()),
      file: refused,
    });
    expect(await between.read(GROUP, RKEY, VERSION, ME)).toEqual({ ok: false, reason: "not_found" });
  });

  test("another version, another writer's record or a file the record does not name is refused", async () => {
    expect(await images().read(GROUP, RKEY, WEBP_CID, undefined)).toEqual({ ok: false, reason: "not_found" });
    const theirs = images({ records: (tab) => Response.json({ records: [record(tab, ME)] }) });
    expect(await theirs.read(GROUP, RKEY, VERSION, undefined)).toEqual({ ok: false, reason: "not_found" });
    const swapped = images({ file: () => new Response(new TextEncoder().encode("RIFF\x08\x00\x00\x00WEBPVP8X")) });
    expect(await swapped.read(GROUP, RKEY, VERSION, undefined)).toEqual({ ok: false, reason: "failed" });
  });

  test("a host that is down is unavailable", async () => {
    const { read } = images({ records: () => new Response("", { status: 502 }) });
    expect(await read(GROUP, RKEY, VERSION, undefined)).toEqual({ ok: false, reason: "unavailable" });
    const thrown = images({
      file: () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(await thrown.read(GROUP, RKEY, VERSION, undefined)).toEqual({ ok: false, reason: "unavailable" });
  });
});

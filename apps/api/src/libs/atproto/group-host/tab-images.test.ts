import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import type { HostedGroups } from "./hosted.ts";
import { createTabImages } from "./tab-images.ts";
import { LIST_RECORDS } from "./space-index.ts";
import { GET_SPACE_BLOB, tabSpace } from "./tabs.ts";
import { internalApi } from "../../../app.ts";
import { testDeps } from "../../../app-tests/test-deps/index.ts";
import type { PagePictureScreen, ReadPicture } from "../../../modules/image/contracts.ts";
import type { PictureCheck } from "../../../modules/image/upload.ts";
import { checkedOnTab } from "../../../modules/image/served.ts";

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

type Host = {
  /** Called with each call to the host before it is answered: what changes meanwhile changes here. */
  before?: (lxm: string, tab: Tab) => void;
  records?: (tab: Tab) => Response;
  file?: (tab: Tab) => Response;
  /** The tab's page and its card, which shows the picture unless said otherwise. */
  page?: (tab: Tab) => object | undefined;
  card?: (tab: Tab) => object | undefined;
  /** Tabs the host does not let the viewer read. */
  unadmitted?: readonly Tab[];
  /** Tabs whose page the host does not answer for. */
  unread?: readonly Tab[];
  /** Those who write the tabs as the group. */
  editors?: readonly Did[] | "unavailable";
  /** What the viewer's server says when asked to sign for a method, else it signs. */
  unsigned?: (lxm: string) => "scope_missing" | "auth_dead" | "transient" | undefined;
  /** What the host lets an editor write on a tab, else its cards. */
  editorsWrite?: string;
};

const CARD = `at://${GROUP}/sh.unset.card/${RKEY}`;
const pageWith = (entry: object = {}, page: object = {}) => ({
  $type: "sh.unset.actor.page",
  cards: [{ uri: CARD, ...entry }],
  ...page,
});
const cardWith = (...pictures: { rkey: string; cid: string }[]) => ({
  $type: "sh.unset.card",
  content: {
    $type: "sh.unset.md.defs#document",
    text: `A card ${pictures.map(({ rkey }) => `![](at://${GROUP}/sh.unset.embed.image/${rkey})`).join(" ")}`,
    images: pictures.map(({ rkey, cid }) => ({
      image: { uri: `at://${GROUP}/sh.unset.embed.image/${rkey}`, cid },
      alt: "",
    })),
  },
});

function images(host: Host = {}, hosted: HostedGroups = async () => ({ ok: true, handle: "riders.c.unset.test" })) {
  const asked: { lxm: string; tab: Tab; auth: string | null; query: URLSearchParams }[] = [];
  const pdsCall = (async (_ctx, did, op) => {
    expect(did).toBe(ME);
    let refused: ReturnType<NonNullable<Host["unsigned"]>>;
    const agent = {
      com: {
        atproto: {
          server: {
            getServiceAuth: async (params: { aud: string; lxm: string }) => {
              host.before?.(`sign ${params.lxm}`, "members");
              refused = host.unsigned?.(params.lxm);
              return { data: { token: `member-${params.aud}-${params.lxm}` } };
            },
          },
        },
      },
    };
    const value = await op(agent as never, undefined as never);
    return refused === undefined ? { kind: "ok", value } : { kind: refused };
  }) as PdsCall;
  const identity = {
    signServiceJwt: async ({ aud, lxm }: { aud: string; lxm: string }) => `unset-${aud}-${lxm}`,
  } as unknown as ServiceIdentity;
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const lxm = url.pathname.slice("/xrpc/".length);
    const tab = (url.searchParams.get("space") ?? "").split("/").at(-1) as Tab;
    asked.push({ lxm, tab, auth: new Headers(init?.headers).get("authorization"), query: url.searchParams });
    host.before?.(lxm, tab);
    if (lxm === LIST_RECORDS) {
      if (host.unadmitted?.includes(tab) === true)
        return Response.json({ error: "NotAuthorized", message: "no role" }, { status: 401 });
      const collection = url.searchParams.get("collection") ?? url.searchParams.get("uri")?.split("/").at(-2) ?? "";
      if (collection === "sh.unset.embed.image")
        return host.records?.(tab) ?? Response.json({ records: [record(tab)] });
      const [rkey, value] = collection.endsWith("page")
        ? ["self", host.page === undefined ? pageWith() : host.page(tab)]
        : [RKEY, host.card === undefined ? cardWith({ rkey: RKEY, cid: VERSION }) : host.card(tab)];
      if (host.unread?.includes(tab) === true) return new Response(null, { status: 503 });
      const uri = `${tabSpace(GROUP, tab)}/${GROUP}/${collection}/${rkey}`;
      return Response.json({ records: value === undefined ? [] : [{ uri, repo: GROUP, cid: VERSION, value }] });
    }
    expect(lxm).toBe(GET_SPACE_BLOB);
    return host.file?.(tab) ?? new Response(WEBP);
  };
  const tabImages = createTabImages({
    url: new URL("https://groups.unset.test"),
    did: HOST,
    identity,
    hosted,
    pdsCall,
    asGroup: async (member, _group, space) => {
      asked.push({ lxm: "asGroup", tab: space.split("/").at(-1) as Tab, auth: null, query: new URLSearchParams() });
      if (host.editors === "unavailable") return { ok: false, failure: "host_unreachable" };
      return host.editors?.includes(member) === true
        ? {
            ok: true,
            value: {
              fetchHandler: () => Promise.reject(new Error("nothing is written")),
              scope: `atproto space:sh.unset.community?authority=${GROUP}&skey=${space.split("/").at(-1)}&${host.editorsWrite ?? "collection=sh.unset.card&action=create"}`,
            },
          }
        : { ok: false, failure: "forbidden" };
    },
    fetch,
    fileFetch: fetch,
  });
  // Most of these are about who may have the picture, which passes any screen.
  const read = (
    group: Did,
    rkey: string,
    cid: string,
    viewer: Did | undefined,
    screen: ReadPicture = async (file) => file,
  ) => tabImages(group, rkey, cid, viewer, screen);
  return { read, asked };
}

/**
 * The tabs listed before the file is asked for and after it, each named once: how many lists a look takes is free. That
 * the file is asked for once keeps a page of pictures from multiplying what the host sends; that a tab is listed again
 * after it is what keeps a picture from someone who lost it meanwhile.
 */
function looks(asked: readonly { lxm: string; tab: Tab }[]) {
  const files = asked.filter(({ lxm }) => lxm === GET_SPACE_BLOB);
  const at = asked.findIndex(({ lxm }) => lxm === GET_SPACE_BLOB);
  const listed = (part: typeof asked) => [
    ...new Set(part.filter(({ lxm }) => lxm === LIST_RECORDS).map(({ tab }) => tab)),
  ];
  return { before: listed(asked.slice(0, at)), files: files.map(({ tab }) => tab), after: listed(asked.slice(at)) };
}

const notHere = () => Response.json({ records: [] });

describe("a community tab's picture", () => {
  test("an account that is not this host's has none here, and the host is not asked", async () => {
    for (const reason of ["not_found", "unavailable"] as const) {
      const { read, asked } = images({}, async () => ({ ok: false, reason }));
      expect(await read(GROUP, RKEY, VERSION, ME)).toEqual({ ok: false, reason });
      expect(asked).toEqual([]);
    }
  });

  test("a Public picture is read as unset, by its URI, and its file comes from the host without metadata", async () => {
    const { read, asked } = images();
    const shown = await read(GROUP, RKEY, VERSION, undefined);
    expect(shown.ok).toBe(true);
    if (shown.ok) expect(new TextDecoder().decode(shown.bytes)).not.toContain("Jane");
    expect(looks(asked)).toEqual({ before: ["public"], files: ["public"], after: ["public"] });
    for (const { lxm, auth } of asked) expect(auth).toBe(`Bearer unset-${HOST}-${lxm}`);
    expect(asked[0]?.query.get("uri")).toBe(uriIn("public"));
    expect(Object.fromEntries(asked.find(({ lxm }) => lxm === GET_SPACE_BLOB)?.query ?? [])).toEqual({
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
    expect(looks(asked)).toEqual({ before: ["public", "members"], files: ["members"], after: ["members"] });
    for (const { lxm, tab, auth } of asked)
      expect(auth).toBe(`Bearer ${tab === "public" ? "unset" : "member"}-${HOST}-${lxm}`);
  });

  test("an Admins picture is read as the viewer after Public and Members", async () => {
    const host = {
      records: (tab: Tab) => (tab === "admins" ? Response.json({ records: [record(tab)] }) : notHere()),
    };
    const { read, asked } = images(host);
    expect((await read(GROUP, RKEY, VERSION, ME)).ok).toBe(true);
    // Only the tab that has it is looked in again.
    expect(looks(asked)).toEqual({ before: ["public", "members", "admins"], files: ["admins"], after: ["admins"] });
    expect(asked.find(({ lxm }) => lxm === GET_SPACE_BLOB)?.auth).toBe(`Bearer member-${HOST}-${GET_SPACE_BLOB}`);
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

describe("a community picture opened by its address", () => {
  const open = async (
    host: Host,
    viewer?: Did,
    { check, screenPicture }: { check?: PictureCheck; screenPicture?: PagePictureScreen } = {},
  ) => {
    const { read } = images(host);
    const api = internalApi(
      testDeps({
        members: { has: async () => false, standing: async () => "unknown" },
        sessions: { current: async () => (viewer === undefined ? null : { did: viewer, expiresAt: new Date() }) },
        authorizer: { may: async () => "allow" },
        communityImages: checkedOnTab(read, check ?? (async () => "clear"), undefined, () => "at://picture"),
        ...(screenPicture === undefined ? {} : { screenPicture }),
      }),
    );
    return (await api.handle(new Request(`http://backend/users/${GROUP}/images/${RKEY}/${VERSION}`))).status;
  };
  const closed: [string, Host][] = [
    ["on a card another app keeps for fewer people", { page: () => pageWith({ visibility: "only-me" }) }],
    ["on a page kept for fewer people", { page: () => pageWith({}, { visibility: "only-me" }) }],
    ["on a card taken off the page", { page: () => ({ $type: "sh.unset.actor.page", cards: [] }) }],
    ["on a card that was deleted", { card: () => undefined }],
    ["a card showed before its picture was changed", { card: () => cardWith({ rkey: RKEY, cid: WEBP_CID }) }],
  ];

  test("opens while a card on the tab shows it", async () => {
    expect(await open({})).toBe(200);
  });

  test.each(closed)("%s opens for someone who edits the tab, as in its picture chooser", async (_where, host) => {
    expect(await open({ ...host, editors: [ME] }, ME)).toBe(200);
    expect(await open({ ...host, editors: "unavailable" }, ME)).toBe(404);
    // Someone who writes other records there, or only deletes cards, shows no picture and is shown none.
    for (const editorsWrite of [
      "collection=com.example.other&action=create",
      "collection=sh.unset.card&action=delete",
      "action=read",
    ])
      expect(await open({ ...host, editors: [ME], editorsWrite }, ME)).toBe(404);
  });

  test("a card on a tab for fewer people shows a picture kept on a wider one, to those who read both", async () => {
    const host: Host = {
      records: (tab) => (tab === "public" ? Response.json({ records: [record(tab)] }) : notHere()),
      page: (tab) => (tab === "members" ? pageWith() : { $type: "sh.unset.actor.page", cards: [] }),
    };
    expect(await open(host, ME)).toBe(200);
    expect(await open(host)).toBe(404);
    const outsider = { ...host, unadmitted: ["members", "admins"] as const };
    expect(await open(outsider, ME)).toBe(404);
  });

  test("a tab that cannot be read is unavailable, the same whether or not the picture is there", async () => {
    for (const records of [undefined, notHere]) {
      const host: Host = { unread: ["public"], ...(records === undefined ? {} : { records }) };
      expect(await open(host)).toBe(503);
      expect(await open(host, ME)).toBe(503);
    }
  });

  test.each(closed)("%s is not found, for a visitor and a member", async (_where, host) => {
    expect(await open(host)).toBe(404);
    expect(await open(host, ME)).toBe(404);
  });

  describe("while its file is on the way", () => {
    /** The picture is kept on `kept` and shown by a card on Members; `change` comes just before the file is answered. */
    const during = (change: (host: Host) => void, kept: Tab = "members", more: Host = {}) => {
      const host: Host = {
        records: (tab) => (tab === kept ? Response.json({ records: [record(tab)] }) : notHere()),
        page: (tab) => (tab === "members" ? pageWith() : { $type: "sh.unset.actor.page", cards: [] }),
        ...more,
      };
      host.before = (lxm) => {
        if (lxm === GET_SPACE_BLOB) change(host);
      };
      return open(host, ME);
    };
    const none = { $type: "sh.unset.actor.page", cards: [] };

    test("nothing changes: it is given", async () => {
      expect(await during(() => undefined)).toBe(200);
      expect(await during(() => undefined, "public")).toBe(200);
    });

    test.each<[string, (host: Host) => void]>([
      ["its card is taken off the page", (host) => (host.page = () => none)],
      ["its card is kept for fewer people", (host) => (host.page = () => pageWith({ visibility: "only-me" }))],
      ["its card gets another picture", (host) => (host.card = () => cardWith({ rkey: RKEY, cid: WEBP_CID }))],
      ["the reader is taken off the community", (host) => (host.unadmitted = ["members", "admins"])],
      ["the picture is deleted", (host) => (host.records = notHere)],
    ])("%s: it is not found", async (_what, change) => {
      expect(await during(change)).toBe(404);
      expect(await during(change, "public")).toBe(404);
    });

    test("an editor who may no longer edit is not given one that no card shows", async () => {
      const editing = { page: () => none, editors: [ME] };
      expect(await during(() => undefined, "members", editing)).toBe(200);
      expect(await during((host) => (host.editors = []), "members", editing)).toBe(404);
    });

    test("a file that does not come is said only to someone who may still have it", async () => {
      const away = { file: () => new Response(null, { status: 503 }) };
      expect(await during(() => undefined, "members", away)).toBe(503);
      expect(await during((host) => (host.page = () => none), "members", away)).toBe(404);
    });

    test("a file that breaks off half way is said only to someone who may still have it", async () => {
      /** The body fails once `change` is made. */
      const breaking = (change: (host: Host) => void) => {
        const host: Host = {};
        const file = () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                change(host);
                controller.error(new Error("connection closed"));
              },
            }),
          );
        return open(Object.assign(host, { file }), ME);
      };
      expect(await breaking(() => undefined)).toBe(503);
      expect(await breaking((host) => (host.page = () => none))).toBe(404);
      expect(await breaking((host) => (host.unadmitted = ["public", "members", "admins"]))).toBe(404);
    });

    test("a host that no longer answers for the card leaves it unavailable", async () => {
      expect(await during((host) => (host.unread = ["members"]))).toBe(503);
    });
  });

  describe.each(["check", "screenPicture"] as const)("while it waits for the %s", (wait) => {
    const during = (change: (host: Host) => void, answer: "clear" | "unavailable" = "clear") => {
      const host: Host = {
        records: (tab) => (tab === "members" ? Response.json({ records: [record(tab)] }) : notHere()),
      };
      return open(host, ME, {
        [wait]: async (bytes: Did | Uint8Array) => {
          change(host);
          if (wait === "check") return answer;
          return answer === "clear" ? { ok: true, bytes } : { ok: false, reason: answer };
        },
      });
    };

    test("nothing changes: it is given, or unavailable without an answer", async () => {
      expect(await during(() => undefined)).toBe(200);
      expect(await during(() => undefined, "unavailable")).toBe(503);
    });

    test.each<[string, (host: Host) => void]>([
      ["the reader is taken off the community", (host) => (host.unadmitted = ["members", "admins"])],
      ["its card is taken off the page", (host) => (host.page = () => ({ $type: "sh.unset.actor.page", cards: [] }))],
      ["the picture is deleted", (host) => (host.records = notHere)],
    ])("%s: it is not found, whatever the answer", async (_what, change) => {
      expect(await during(change)).toBe(404);
      expect(await during(change, "unavailable")).toBe(404);
    });
  });

  describe("for a member whose sign-in lets unset list the tab and not ask for its files", () => {
    const unsigned: Host["unsigned"] = (lxm) => (lxm === GET_SPACE_BLOB ? "scope_missing" : undefined);
    const onMembers: Host = {
      unsigned,
      records: (tab) => (tab === "members" ? Response.json({ records: [record(tab)] }) : notHere()),
    };
    const answer = async (host: Host, viewer?: Did) => {
      const { read, asked } = images(host);
      const said = await read(GROUP, RKEY, VERSION, viewer);
      return { said: said.ok ? "shown" : said.reason, files: asked.filter(({ lxm }) => lxm === GET_SPACE_BLOB).length };
    };

    test("a picture they are shown says to sign in again, and its file is not asked for as anyone else", async () => {
      expect(await open(onMembers, ME)).toBe(403);
      expect(await answer(onMembers, ME)).toEqual({ said: "scope_missing", files: 0 });
    });

    test("a Public one is drawn: unset reads it as itself", async () => {
      expect(await answer({ unsigned }, ME)).toEqual({ said: "shown", files: 1 });
    });

    test.each<[string, Host, Did | undefined]>([
      ["a visitor", onMembers, undefined],
      ["someone the host does not let read the tab", { ...onMembers, unadmitted: ["members", "admins"] }, ME],
      ["a reader of a picture no card shows", { ...onMembers, page: () => ({ cards: [] }) }, ME],
      ["a reader of a picture that is gone", { ...onMembers, records: notHere }, ME],
      ["one whose sign-in does not list the tab either", { ...onMembers, unsigned: () => "scope_missing" }, ME],
    ])("%s is told nothing is there", async (_who, host, viewer) => {
      expect(await open(host, viewer)).toBe(404);
    });

    test("someone taken off the community meanwhile is told nothing is there", async () => {
      const host = { ...onMembers };
      host.before = (lxm) => {
        if (lxm === `sign ${GET_SPACE_BLOB}`) host.unadmitted = ["members", "admins"];
      };
      expect(await open(host, ME)).toBe(404);
    });

    test("an ended sign-in, a server that does not answer and a host that is away do not ask for it", async () => {
      const but = (failure: "auth_dead" | "transient"): Host => ({
        ...onMembers,
        unsigned: (lxm) => (lxm === GET_SPACE_BLOB ? failure : undefined),
      });
      expect(await open(but("auth_dead"), ME)).toBe(404);
      expect(await open(but("transient"), ME)).toBe(503);
      expect(await open({ ...onMembers, unread: ["members"] }, ME)).toBe(503);
    });
  });

  test("one that no card shows takes the same work as one that is not there", async () => {
    const work = async (records: Host["records"]) => {
      const { read, asked } = images({
        page: () => ({ $type: "sh.unset.actor.page", cards: [] }),
        ...(records === undefined ? {} : { records }),
      });
      expect(await read(GROUP, RKEY, VERSION, ME)).toEqual({ ok: false, reason: "not_found" });
      return asked.map(({ lxm, tab }) => (lxm === "asGroup" ? lxm : `${lxm} ${tab}`)).toSorted();
    };
    expect(await work(undefined)).toEqual(await work(notHere));
  });
});

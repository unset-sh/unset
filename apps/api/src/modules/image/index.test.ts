import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { pictureRow } from "../../shared/documents/narrowing.ts";
import { DEFAULT_STYLE } from "../../shared/documents/style.ts";
import { internalApi } from "../../app.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";
import { PICTURE, requestBody, problemOf } from "../../app-tests/test-deps/requests.ts";

describe("a picture upload", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const allowed = { may: async () => "allow" as const };
  const DRAFT = {
    id: "11111111-1111-4111-8111-111111111111",
    width: 640,
    height: 480,
  };
  const upload = (app: ReturnType<typeof internalApi>, bytes: Uint8Array = PICTURE) =>
    app.handle(
      new Request("http://backend/me/images", {
        method: "POST",
        ...requestBody(bytes),
      }),
    );
  const codeOf = async (response: Response) => ((await problemOf(response)) as { code: string }).code;

  test("becomes_a_draft_for_the_session_did_from_the_exact_bytes", async () => {
    const seen: { did: Did; bytes: number[] }[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        images: {
          open: true,
          upload: async (did, bytes) => {
            seen.push({ did, bytes: [...bytes] });
            return { ok: true, draft: DRAFT };
          },
        },
      }),
    );
    const response = await upload(app);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(DRAFT);
    expect(seen).toEqual([{ did: ME, bytes: [...PICTURE] }]);
  });

  test("a_new_member_past_today_s_uploads_is_refused_before_reading_and_an_upload_that_made_no_draft_gives_back_what_it_was_charged", async () => {
    const refunded: string[] = [];
    let spentFor: Date | undefined;
    const app = (
      answer: "charged" | "ok" | "limited" | "unavailable",
      code?: "busy" | "refused" | "too_many" | "unavailable",
    ) =>
      internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          trust: {
            ...testDeps().trust,
            allow: async (_did, _action, at) => ((spentFor = at), answer),
            refund: async (_did, action, at) => void refunded.push(at === spentFor ? action : "another moment"),
          },
          images: {
            open: true,
            upload: async () => (code === undefined ? expect.unreachable() : { ok: false, code }),
          },
        }),
      );
    const limited = await upload(app("limited"));
    expect([limited.status, await codeOf(limited)]).toEqual([429, "new_member_limit"]);
    const unknown = await upload(app("unavailable"));
    expect([unknown.status, await codeOf(unknown)]).toEqual([503, "trust_unavailable"]);
    expect((await upload(app("charged", "refused"))).status).toBe(422);
    // Not limited, so not charged: giving one back would undo an earlier upload's.
    expect((await upload(app("ok", "busy"))).status).toBe(503);
    expect(refunded).toEqual([]);
    for (const [code, status] of [
      ["busy", 503],
      ["unavailable", 503],
      ["too_many", 429],
    ] as const) {
      refunded.length = 0;
      expect((await upload(app("charged", code))).status).toBe(status);
      expect([code, ...refunded]).toEqual([code, "upload"]);
    }
  });

  test("a_deployment_that_takes_no_uploads_refuses_before_reading_the_picture", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        images: { open: false },
      }),
    );
    const response = await upload(app);
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("uploads_off");
  });

  test("an_empty_body_is_no_picture", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        images: { open: true },
      }),
    );
    expect((await upload(app, new Uint8Array(0))).status).toBe(422);
  });

  test("each_refusal_is_its_status_and_code", async () => {
    const cases = [
      ["refused", 422],
      ["unsupported", 422],
      ["animated", 422],
      ["unreadable", 422],
      ["too_detailed", 422],
      ["too_large", 413],
      ["too_many", 429],
      ["busy", 503],
      ["unavailable", 503],
      ["uploads_off", 403],
    ] as const;
    for (const [code, status] of cases) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          images: { open: true, upload: async () => ({ ok: false, code }) },
        }),
      );
      const response = await upload(app);
      expect({
        code,
        status: response.status,
        body: await codeOf(response),
      }).toEqual({ code, status, body: code });
    }
  });

  test("a_second_upload_while_one_runs_is_busy_and_the_first_still_lands", async () => {
    let finish: (value: { ok: true; draft: typeof DRAFT }) => void = () => {};
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        images: {
          open: true,
          upload: () => new Promise((done) => (finish = done)),
        },
      }),
    );
    const first = upload(app);
    await Bun.sleep(5);
    const second = await upload(app);
    expect(second.status).toBe(503);
    expect(await codeOf(second)).toBe("busy");
    finish({ ok: true, draft: DRAFT });
    expect((await first).status).toBe(201);
  });
});

describe("a library image", () => {
  const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const RKEY = "3jzfcijpj2z2i";
  const VERSION = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
  const FILE = new Uint8Array([82, 73, 70, 70, 8, 0, 0, 0, 87, 69, 66, 80]);
  const read = (app: ReturnType<typeof internalApi>, path = `/users/${DID}/images/${RKEY}/${VERSION}`) =>
    app.handle(new Request(`http://backend${path}`));

  /** The owner's public page, with one card that shows the picture. */
  const shown = {
    sessions: { current: async () => null },
    authorizer: { may: async () => "allow" as const },
    publicProfiles: {
      read: async () => ({
        ok: true as const,
        profile: { did: DID, handle: "owner.test" },
        cards: [
          {
            type: "image",
            image: { image: { uri: `at://${DID}/sh.unset.embed.image/${RKEY}`, cid: VERSION }, alt: "" },
          },
        ] as never,
        visibility: "public" as const,
        style: DEFAULT_STYLE,
      }),
    },
  };

  test("answers_the_file_bytes_for_its_address_with_no_session", async () => {
    const asked: string[][] = [];
    const app = internalApi(
      testDeps({
        ...shown,
        libraryImages: {
          read: async (did, rkey, cid) => {
            asked.push([did, rkey, cid]);
            return { ok: true, bytes: FILE };
          },
        },
      }),
    );
    const response = await read(app);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(FILE);
    expect(asked).toEqual([[DID, RKEY, VERSION]]);
  });

  test("a_public_page_closed_to_visitors_gives_them_no_picture_either", async () => {
    for (const [decision, status] of [
      ["deny", 404],
      ["unavailable", 503],
    ] as const) {
      const authorizer = { may: async () => decision };
      const libraryImages = { read: () => Promise.reject(new Error("read all the same")) };
      expect((await read(internalApi(testDeps({ ...shown, authorizer, libraryImages })))).status).toBe(status);
    }
  });

  test("each_failure_is_its_status_and_code", async () => {
    const cases = [
      ["not_found", 404, "not_found"],
      ["failed", 502, "failed"],
      ["unavailable", 503, "pds_unreachable"],
    ] as const;
    for (const [reason, status, code] of cases) {
      const app = internalApi(
        testDeps({
          ...shown,
          libraryImages: { read: async () => ({ ok: false, reason }) },
        }),
      );
      const response = await read(app);
      const body = ((await problemOf(response)) as { code: string }).code;
      expect({ reason, status: response.status, body }).toEqual({
        reason,
        status,
        body: code,
      });
    }
  });

  test("an_address_that_is_not_a_did_rkey_and_cid_is_refused_before_any_read", async () => {
    const app = internalApi(testDeps());
    for (const path of [
      `/users/alice.example.com/images/${RKEY}/${VERSION}`,
      `/users/${DID}/images/a%2Fb/${VERSION}`,
      `/users/${DID}/images/${RKEY}/QmNotBase32`,
    ]) {
      expect({ path, status: (await read(app, path)).status }).toEqual({
        path,
        status: 422,
      });
    }
  });

  test("a_picture_outside_the_repo_is_shown_only_through_a_card_the_caller_is_shown_that_names_it", async () => {
    const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const sourceUri = `at://${DID}/sh.unset.card/${RKEY}`;
    const card = (cid: string) =>
      ({
        type: "image",
        sourceUri,
        image: {
          image: { uri: `at://${DID}/sh.unset.embed.image/${RKEY}`, cid },
          alt: "",
        },
      }) as never;
    const asked: string[] = [];
    const base = testDeps();
    const app = ({
      viewer,
      page = "allow",
      decision = "allow",
      blocked = false,
      privateCards = [card(VERSION)],
      followerCards = null,
    }: {
      viewer: string | null;
      /** Whether the caller may read the page at all, and `decision`, its cards for signed-in members. */
      page?: "allow" | "deny" | "unavailable";
      decision?: "allow" | "deny";
      blocked?: boolean | null;
      privateCards?: never[];
      followerCards?: never[] | null;
    }) =>
      internalApi(
        testDeps({
          graph: {
            ...base.graph,
            safety: async () =>
              blocked === null
                ? { ok: false, failure: "pds_unreachable" }
                : { ok: true, value: { blocked, muted: false } },
            side: async (_viewer, _owner, kind) => ({
              ok: true,
              value: kind === "follow" && followerCards !== null ? "accepted" : "none",
            }),
          },
          libraryImages: {
            read: async () => ({ ok: false, reason: "not_found" }),
          },
          privateImages: {
            read: async (did) => {
              asked.push(did);
              return { ok: true, bytes: FILE };
            },
          },
          publicProfiles: {
            read: async () => ({
              ok: true,
              profile: { did: DID, handle: "owner.test" },
              cards: [],
              visibility: "public",
              style: DEFAULT_STYLE,
            }),
          },
          privatePages: {
            read: async (_owner, keep) => {
              const level = followerCards === null ? "signed-in" : "followers";
              const ref = { uri: sourceUri, rkey: RKEY, visibility: level };
              return { ok: true, cards: keep(ref) ? privateCards : [], listed: [ref] };
            },
          },
          audiencePages: {
            read: async (_viewer, _owner, audience) =>
              audience === "followers" && followerCards !== null
                ? { ok: true, cards: followerCards }
                : { ok: false, reason: "forbidden" },
          },
          sessions: {
            current: async () => (viewer === null ? null : { did: viewer, expiresAt: new Date() }) as never,
          },
          authorizer: { may: async (_who, action) => (action === "read" ? page : decision) },
        }),
      );
    expect((await read(app({ viewer: null }))).status).toBe(404);
    expect((await read(app({ viewer: OTHER, decision: "deny" }))).status).toBe(404);
    expect((await read(app({ viewer: OTHER, privateCards: [card("bafyother")] }))).status).toBe(404);
    for (const [page, status] of [
      ["deny", 404],
      ["unavailable", 503],
    ] as const)
      expect((await read(app({ viewer: OTHER, page, followerCards: [card(VERSION)] }))).status).toBe(status);
    expect((await read(app({ viewer: OTHER, blocked: true }))).status).toBe(404);
    expect((await read(app({ viewer: OTHER, blocked: null }))).status).toBe(404);
    expect(asked).toEqual([]);
    const member = await read(app({ viewer: OTHER }));
    expect(new Uint8Array(await member.arrayBuffer())).toEqual(FILE);
    expect(
      (
        await read(
          app({
            viewer: OTHER,
            decision: "deny",
            followerCards: [card(VERSION)],
          }),
        )
      ).status,
    ).toBe(200);
    expect((await read(app({ viewer: DID, decision: "deny", privateCards: [] }))).status).toBe(200);
    expect(asked).toEqual([DID, DID, DID]);
  });

  test("a_private_picture_that_cannot_be_read_now_is_said_only_to_those_who_may_have_it", async () => {
    const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const asked: string[] = [];
    const { graph } = testDeps();
    const app = (viewer: string | null, decision: "allow" | "deny" = "allow") =>
      internalApi(
        testDeps({
          graph: {
            ...graph,
            safety: async () => ({ ok: true, value: { blocked: false, muted: false } }),
          },
          libraryImages: { read: async () => ({ ok: false, reason: "not_found" }) },
          privateImages: {
            read: async (_owner, _rkey, _cid, viewer) => {
              asked.push(viewer);
              return { ok: false, reason: "unavailable" };
            },
          },
          publicProfiles: {
            read: async () => ({ ...(await shown.publicProfiles.read()), cards: [] }),
          },
          privatePages: {
            read: async () => ({ ok: true, cards: (await shown.publicProfiles.read()).cards, listed: [] }),
          },
          sessions: {
            current: async () => (viewer === null ? null : { did: viewer, expiresAt: new Date() }) as never,
          },
          authorizer: { may: async (_who, action) => (action === "read" ? "allow" : decision) },
        }),
      );
    expect((await read(app(DID))).status).toBe(503);
    expect((await read(app(OTHER))).status).toBe(503);
    expect((await read(app(OTHER, "deny"))).status).toBe(404);
    expect((await read(app(null))).status).toBe(404);
    expect(asked).toEqual([DID, OTHER]);
  });

  test.each(["public", "private"] as const)(
    "a_%s_picture_that_does_not_come_is_not_said_once_its_card_closed_meanwhile",
    async (store) => {
      const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
      const answers = async (closes: boolean) => {
        let closed = false;
        const away = async () => {
          closed = closes;
          return { ok: false as const, reason: "unavailable" as const };
        };
        const cards = (await shown.publicProfiles.read()).cards;
        const open = (where: "public" | "private") => (where === store && !closed ? cards : []);
        const close = { version: "1", card: "a", level: "only-me", state: "moving", at: "" };
        return (
          await read(
            internalApi(
              testDeps({
                graph: {
                  ...testDeps().graph,
                  safety: async () => ({ ok: true, value: { blocked: false, muted: false } }),
                },
                libraryImages: { read: away },
                privateImages: { read: away },
                publicProfiles: {
                  read: async () => ({
                    ...(await shown.publicProfiles.read()),
                    cards: open("public"),
                    changes: new Set(closed ? ["1"] : []),
                  }),
                },
                privatePages: { read: async () => ({ ok: true, cards: open("private"), listed: [] }) },
                narrowings: {
                  ...testDeps().narrowings,
                  of: async () => (closed ? [close as never] : []),
                  lastLook: async () => ({ changes: closed ? ["1"] : [], owner: "member", reader: "member" }),
                },
                sessions: { current: async () => ({ did: OTHER, expiresAt: new Date() }) as never },
                authorizer: { may: async () => "allow" },
              }),
            ),
          )
        ).status;
      };
      expect(await answers(false)).toBe(503);
      expect(await answers(true)).toBe(404);
    },
  );

  test("a_picture_of_a_member's_space_or_a_community_that_comes_after_its_time_is_not_given", async () => {
    const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const late = async () => {
      await Bun.sleep(300);
      return { ok: true as const, bytes: FILE };
    };
    const cards = (await shown.publicProfiles.read()).cards;
    const statusOf = async (known: "known" | "unknown") => {
      const began = performance.now();
      const response = await read(
        internalApi(
          testDeps({
            readMs: 100,
            graph: {
              ...testDeps().graph,
              safety: async () => ({ ok: true, value: { blocked: false, muted: false } }),
            },
            members: { ...testDeps().members, standing: async () => known },
            privateImages: { read: late },
            communityImages: late,
            publicProfiles: { read: async () => ({ ...(await shown.publicProfiles.read()), cards: [] }) },
            privatePages: { read: async () => ({ ok: true, cards, listed: [] }) },
            sessions: { current: async () => ({ did: OTHER, expiresAt: new Date() }) as never },
            authorizer: { may: async () => "allow" },
          }),
        ),
      );
      expect(performance.now() - began).toBeLessThan(250);
      return response.status;
    };
    expect([await statusOf("known"), await statusOf("unknown")]).toEqual([503, 503]);
  });

  test("a_picture_is_read_from_the_store_of_the_card_that_shows_it_and_from_no_other", async () => {
    const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const stores = async (viewer: string, where: "public" | "private", holds: "public" | "private") => {
      const asked: string[] = [];
      const answer = (store: "public" | "private") => async () => {
        asked.push(store);
        return store === holds
          ? { ok: true as const, bytes: FILE }
          : { ok: false as const, reason: "not_found" as const };
      };
      const cards = (await shown.publicProfiles.read()).cards;
      const app = internalApi(
        testDeps({
          graph: {
            ...testDeps().graph,
            safety: async () => ({ ok: true, value: { blocked: false, muted: false } }),
          },
          libraryImages: { read: answer("public") },
          privateImages: { read: answer("private") },
          publicProfiles: {
            read: async () => ({ ...(await shown.publicProfiles.read()), cards: where === "public" ? cards : [] }),
          },
          privatePages: { read: async () => ({ ok: true, cards: where === "private" ? cards : [], listed: [] }) },
          sessions: { current: async () => ({ did: viewer, expiresAt: new Date() }) as never },
          authorizer: { may: async () => "allow" },
        }),
      );
      return [(await read(app)).status, ...asked];
    };
    expect(await stores(OTHER, "public", "public")).toEqual([200, "public"]);
    expect(await stores(OTHER, "private", "private")).toEqual([200, "private"]);
    // The same address in the other store is another record, whoever may read that one.
    expect(await stores(OTHER, "private", "public")).toEqual([404, "private"]);
    expect(await stores(OTHER, "public", "private")).toEqual([404, "public"]);
    // The owner's library shows pictures no card does, from both.
    expect(await stores(DID, "private", "private")).toEqual([200, "public", "private"]);
  });

  test("an_avatar_is_read_by_owner_did_and_blob_cid", async () => {
    const asked: (string | undefined)[][] = [];
    const app = internalApi(
      testDeps({
        libraryImages: {
          readAvatar: async (did, cid) => {
            asked.push([did, cid]);
            return { ok: true, bytes: FILE };
          },
        },
      }),
    );
    const response = await read(app, `/users/${DID}/avatar?cid=${VERSION}`);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(FILE);
    expect((await read(app, `/users/${DID}/avatar`)).status).toBe(200);
    expect(asked).toEqual([
      [DID, VERSION],
      [DID, undefined],
    ]);
    expect((await read(app, `/users/alice.example.com/avatar`)).status).toBe(422);
  });

  test.each(["conflict", "finished"] as const)(
    "a_deleted_picture_is_no_avatar_unless_the_profile_names_it: %s",
    async (state) => {
      const [DELETED, NAMED] = ["bafkreideleted", "bafkreinamed"];
      /** Whether anyone gets the avatar while the server still has `onServer` and the profile names `named`. */
      const avatar = async (onServer: string, asked?: string, named: string | undefined = NAMED) => {
        const app = internalApi(
          testDeps({
            narrowings: {
              ...testDeps().narrowings,
              of: async () => [
                {
                  card: pictureRow(DELETED),
                  level: "only-me",
                  ownLevel: null,
                  withPage: false,
                  version: "1",
                  state,
                  sourceCid: "3jzfcijpj2z2c@3jzfcijpj2z2a",
                  rev: null,
                  deletes: true,
                },
              ],
            },
            publicProfiles: {
              read: async () =>
                ({ ok: true, profile: { did: DID, avatar: named }, cards: [], visibility: "public" }) as never,
            },
            libraryImages: {
              readAvatar: async (_did, cid) =>
                cid === undefined || cid === onServer ? { ok: true, bytes: FILE } : { ok: false, reason: "not_found" },
            },
          }),
        );
        return (await read(app, `/users/${DID}/avatar${asked === undefined ? "" : `?cid=${asked}`}`)).status;
      };
      // The index has not heard yet that the profile named the deleted one since.
      expect(await avatar(DELETED)).toBe(404);
      expect(await avatar(NAMED)).toBe(200);
      // Named by the address of an earlier time, it is no more there.
      expect(await avatar(DELETED, DELETED)).toBe(404);
      expect(await avatar(NAMED, NAMED)).toBe(200);
      // Chosen again since, it is the avatar.
      if (state === "finished") expect(await avatar(DELETED, DELETED, DELETED)).toBe(200);
    },
  );

  test.each([
    ["active", 200],
    ["nothing", 503],
  ] as const)(
    "an_avatar_whose_deletion_was_looked_up_goes_by_what_that_read_heard_of_the_account: %s",
    async (hostSaid, status) => {
      const [DELETED, NAMED] = ["bafkreideleted", "bafkreinamed"];
      const deps = testDeps();
      const app = internalApi(
        testDeps({
          members: { ...deps.members, standing: async () => "unrecorded" },
          sessions: { current: async () => null },
          narrowings: {
            ...deps.narrowings,
            of: async () => [{ card: pictureRow(DELETED), version: "1", state: "settled" } as never],
          },
          publicProfiles: {
            read: async () => ({ ok: true, profile: { did: DID, avatar: NAMED }, cards: [], hostSaid }) as never,
            servedByHost: () => Promise.reject(new Error("asked a second time")),
          },
          libraryImages: { readAvatar: async () => ({ ok: true, bytes: FILE }) },
        }),
      );
      expect((await app.handle(new Request(`http://backend/users/${DID}/avatar`))).status).toBe(status);
    },
  );

  test("an_account_unset_does_not_know_is_not_found_and_nothing_is_fetched", async () => {
    const fetched: string[] = [];
    const app = (standing: () => Promise<"known" | "hidden" | "unknown">) =>
      internalApi(
        testDeps({
          members: { has: async () => false, standing },
          sessions: { current: async () => null },
          libraryImages: {
            read: async (did) => {
              fetched.push(did);
              return { ok: true, bytes: FILE };
            },
            readAvatar: async (did) => {
              fetched.push(did);
              return { ok: true, bytes: FILE };
            },
          },
        }),
      );
    for (const path of [`/users/${DID}/images/${RKEY}/${VERSION}`, `/users/${DID}/avatar`]) {
      const unknown = await read(
        app(async () => "unknown"),
        path,
      );
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toMatchObject({ code: "not_found" });
      const down = await read(
        app(() => Promise.reject(new Error("down"))),
        path,
      );
      expect(down.status).toBe(503);
      expect(await down.json()).toMatchObject({ code: "pds_unreachable" });
    }
    expect(fetched).toEqual([]);
  });

  test("a_hidden_member's_pictures_reach_only_the_member_and_are_never_asked_of_a_community", async () => {
    const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
    const asked: string[] = [];
    const community = async () => {
      asked.push("community");
      return { ok: true as const, bytes: FILE };
    };
    const app = (viewer: Did | null) =>
      internalApi(
        testDeps({
          members: { has: async () => true, standing: async () => "hidden" },
          sessions: { current: async () => (viewer === null ? null : { did: viewer, expiresAt: new Date() }) },
          communityImages: community,
          communityAvatars: community,
          libraryImages: {
            read: async () => {
              asked.push("library");
              return { ok: true, bytes: FILE };
            },
            readAvatar: async () => {
              asked.push("avatar");
              return { ok: true, bytes: FILE };
            },
          },
        }),
      );
    for (const viewer of [null, OTHER])
      for (const path of [`/users/${DID}/images/${RKEY}/${VERSION}`, `/users/${DID}/avatar`])
        expect((await read(app(viewer), path)).status).toBe(404);
    expect(asked).toEqual([]);
    expect((await read(app(DID as Did))).status).toBe(200);
    expect((await read(app(DID as Did), `/users/${DID}/avatar`)).status).toBe(200);
    expect(asked).toEqual(["library", "avatar"]);
  });

  test("a_did_unset_does_not_know_has_its_avatar_asked_of_the_group_host_as_a_community", async () => {
    const asked: unknown[][] = [];
    const app = internalApi(
      testDeps({
        members: { has: async () => false, standing: async () => "unknown" },
        sessions: { current: async () => null },
        communityAvatars: async (...args) => {
          asked.push(args);
          return { ok: true, bytes: FILE };
        },
      }),
    );
    const shown = await read(app, `/users/${DID}/avatar?cid=${VERSION}`);
    expect(shown.status).toBe(200);
    expect(new Uint8Array(await shown.arrayBuffer())).toEqual(FILE);
    expect(asked).toEqual([[DID, VERSION]]);
  });

  test("a_did_unset_does_not_know_is_asked_of_the_group_host_as_a_community_with_an_active_viewer", async () => {
    const VIEWER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const answers = async (viewer: string | null, active: "allow" | "deny" | "unavailable") => {
      const asked: unknown[][] = [];
      const app = internalApi(
        testDeps({
          members: { has: async () => false, standing: async () => "unknown" },
          sessions: { current: async () => (viewer === null ? null : { did: viewer as Did, expiresAt: new Date() }) },
          authorizer: { may: async () => active },
          communityImages: async (...args) => {
            asked.push(args.slice(0, 4));
            return args[3] === undefined ? { ok: false, reason: "not_found" } : { ok: true, bytes: FILE };
          },
        }),
      );
      return [(await read(app)).status, ...asked];
    };
    expect(await answers(null, "allow")).toEqual([404, [DID, RKEY, VERSION, undefined]]);
    expect(await answers(VIEWER, "allow")).toEqual([200, [DID, RKEY, VERSION, VIEWER]]);
    // Someone whose account is inactive is a visitor to it, and while that cannot be told nothing is asked.
    expect(await answers(VIEWER, "deny")).toEqual([404, [DID, RKEY, VERSION, undefined]]);
    expect(await answers(VIEWER, "unavailable")).toEqual([503]);
  });
});

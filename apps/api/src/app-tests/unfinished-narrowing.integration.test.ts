// A change to fewer people, stopped at every single write it makes. The member asks through their own routes, everyone
// else looks through theirs, and the page job's pass runs in between, with the recorded changes and the index in
// Postgres. The member's repo and spaces and the authorizer stand in, naming records by their content as a PDS does. A write
// is refused, or lands with its answer lost, or is the last thing the process does. After each, nobody sees more than
// before, nothing the member wrote is gone, and the change ends clean or asks them. Fails, never skips, without Postgres.
import { spaceAnswer } from "../libs/atproto/test-space-rules.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { isDeepStrictEqual } from "node:util";
import { recordCid } from "@unset-sh/lexicons";
import {
  type Authorizer,
  ownProfile,
  principalOf,
  type ProfileVisibility,
  type ReadAt,
} from "../shared/authz/index.ts";
import type { CardRepo, SpaceCardRepo } from "../shared/documents/card-repo.ts";
import { pictureFiles } from "../modules/page/card-visibility.ts";
import { loosePictures, moveLoosePictures } from "../modules/page/loose-pictures.ts";
import { finishPage } from "../modules/page/finish-narrowings.ts";
import { type LastLooks, LATE_COPIES, type Narrowings } from "../shared/documents/narrowing.ts";
import { createPageLease } from "../shared/documents/page-lease.ts";
import { noted } from "../shared/documents/repo-head.ts";
import { CARD_COLLECTION, type PublicRecordRead } from "../shared/documents/public-page.ts";
import { namedImages } from "../shared/documents/card-pictures.ts";
import { parseDocument } from "../shared/records/document.ts";
import { PAGE_COLLECTION } from "../shared/documents/visibility.ts";
import { type Audience } from "../shared/records/audience.ts";
import { publishPage, withdrawAudience } from "../modules/page/audience-copies.ts";
import { recordedCopies } from "../modules/page/copies.ts";
import { createProfileVisibility, type ProfileStore } from "../modules/profile/operations.ts";
import { dropAvatarIn } from "../modules/profile/operations.ts";
import { chosenAvatar } from "../shared/records/profile.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { createPublicPages } from "../shared/authz/public-page.ts";
import { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import { ATPROTO_RESPONSE_MAX_BYTES } from "../libs/atproto/bounded-fetch.ts";
import { online } from "../libs/atproto/identity.fake.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { memberClient } from "../libs/atproto/pds/repo-client.ts";
import { createPrivatePages, createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { LockNamespace, queuesFor, takePlace } from "../libs/postgres/lock.ts";
import { leaseOn } from "../libs/postgres/work-lease.ts";
import { createStandings } from "../libs/postgres/authorizer.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { eraseRows } from "../libs/postgres/test-erasure.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createPageNarrowings, recordLevel } from "../libs/postgres/page-narrowings.ts";
import { createLevelTurns } from "../modules/page/level-turns.ts";
import { createPageUnpublished } from "../libs/postgres/page-unpublished.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { internalApi } from "../app.ts";
import type { Logger } from "../shared/log/index.ts";
import { testDeps } from "./test-deps/index.ts";

const IMAGE_COLLECTION = "sh.unset.embed.image";
const PROFILE_COLLECTION = "sh.unset.actor.profile";
const NOW = "2026-12-02T12:00:00.000Z";
const BYTES = new Uint8Array([1, 2, 3]);
/** The revision of a space after `count` batches, as a TID (atproto.com/specs/tid): base 32, in digits of its own. */
const spaceRev = (count: number) =>
  `3n3nuu2${count.toString(32).padStart(6, "0")}`.replace(/(?<=^.{7}.*)./g, (digit) =>
    "234567abcdefghijklmnopqrstuvwxyz".charAt(Number.parseInt(digit, 32)),
  );
const BLOB = {
  $type: "blob",
  ref: { $link: "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy" },
  mimeType: "image/webp",
  size: 3,
} as const;

/** Another picture, of its own bytes. */
const OTHER_BYTES = new Uint8Array([4, 5, 6]);
const OTHER_BLOB = {
  ...BLOB,
  ref: { $link: "bafkreidy4gdhtytwdf52ezgzphk7kjv4kf7yyxjehyfqhwbbxf4mrkmx2u" },
} as const;

/** What a reader of the space makes of BYTES when they carry metadata: the same picture without it, a file of its own. */
const CLEAN_BYTES = new Uint8Array([7, 8, 9]);
const CLEAN_BLOB = {
  ...BLOB,
  ref: { $link: "bafkreidguz2xcupy5zk5wetxc3d6hxhax2ahjnsoedw2kqxfyhsgzkoedy" },
} as const;
const FILES = [
  { file: BLOB, bytes: BYTES },
  { file: OTHER_BLOB, bytes: OTHER_BYTES },
  { file: CLEAN_BLOB, bytes: CLEAN_BYTES },
] as const;

const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };

const did = (name: string) => parseDid(`did:plc:${name.padEnd(24, "a")}`) as Did;
const VIEWERS = {
  visitor: null,
  stranger: did("stranger"),
  follower: did("follower"),
  friend: did("friend"),
} as const;
type Viewer = keyof typeof VIEWERS;
type Views = Record<Viewer, readonly string[]>;
const ADMITTED: Record<Audience, readonly Did[]> = {
  followers: [VIEWERS.follower],
  friends: [VIEWERS.friend],
  chosen: [],
};

type Fault =
  "is refused" | "lands but its answer is lost" | "is the process's last" | "arrives after it was given up on";
class Gone extends Error {}

let postgres: TestPostgres;
let pool: Pool;
let lockPool: Pool;
/** The page job has lock connections of its own. */
let workerLockPool: Pool;
let indexer: Pool;
let sql: (text: string) => Promise<string>;
let members = 0;

beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  lockPool = await postgres.connectAs(database, "backend");
  workerLockPool = await postgres.connectAs(database, "backend");
  indexer = await postgres.connectAs(database, "indexer");
  sql = (text) => postgres.sql(database, text);
}, 60_000);
afterAll(() => postgres?.stop());

/** Where a process stops for a while: with a write still to make, or with it sent and not yet arrived. */
type Place = "before a write" | "a write to the repo" | "a write to a space" | "a write to our own stores";

/** Makes write number `at` fail, or wait, counting every write to Postgres, the repo and each space. */
function faults() {
  let stop: { place: Place; left: number; reached: () => void; resumed: Promise<void> } | undefined;
  let count = 0;
  let plan: { at: number; fault: Fault } | undefined;
  let gone = false;
  let hit = false;
  let away = false;
  let answers = Promise.resolve();
  let sent: (() => Promise<unknown>) | undefined;
  return {
    /** The PDS takes long over every answer from now on, until the function this gives is called. */
    slow() {
      const { promise, resolve } = Promise.withResolvers<void>();
      answers = promise;
      return resolve;
    },
    answers: () => answers,
    /** The write that was given up on reaches its store. */
    arrive: async () => {
      expect(sent).toBeDefined();
      await sent?.();
      sent = undefined;
    },
    /** Whether the member's PDS answers nobody: not the member, nor a reader, nor the worker. */
    away: () => away,
    setAway: (now: boolean) => {
      away = now;
    },
    plan(at: number, fault: Fault) {
      [count, plan, gone, hit] = [0, { at, fault }, false, false];
    },
    clear() {
      [plan, gone] = [undefined, false];
    },
    hit: () => hit,
    /** Stops whoever comes to `place` for the `at`th time from now, until `resume`. */
    stopAt(place: Place, at: number) {
      const [reached, resumed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      stop = { place, left: at, reached: reached.resolve, resumed: resumed.promise };
      return { reached: reached.promise, resume: resumed.resolve };
    },
    async come(place: Place) {
      if (stop?.place !== place || (stop.left -= 1) > 0) return;
      const here = stop;
      stop = undefined;
      here.reached();
      await here.resumed;
    },
    async write<T>(land: () => Promise<T>, failed: () => T): Promise<T> {
      if (gone) throw new Gone();
      count += 1;
      if (plan?.at !== count) return land();
      hit = true;
      if (plan.fault === "is refused") return failed();
      if (plan.fault === "arrives after it was given up on") {
        sent = land;
        return failed();
      }
      await land();
      if (plan.fault === "lands but its answer is lost") return failed();
      gone = true;
      throw new Gone();
    },
  };
}
type Faults = ReturnType<typeof faults>;

/** What a request has just got when something else happens, before it goes on. */
type Moment =
  | "the page"
  | "a decision"
  | "an audience's cards"
  | "the private cards"
  | "the picture's file"
  | "the avatar's file"
  | "the profile record";

/** Runs a change inside the next request to come to a moment, once. */
function interruptions() {
  let next: { readonly after: Moment; readonly change: () => Promise<unknown> } | undefined;
  return {
    plan(after: Moment, change: () => Promise<unknown>) {
      next = { after, change };
    },
    /** `port`, which goes on only once the change planned for `moment` is made; an answer of `ok: false` does not count. */
    at:
      <Asked extends unknown[], Answer>(moment: Moment, port: (...asked: Asked) => Promise<Answer>) =>
      async (...asked: Asked): Promise<Answer> => {
        const answer = await port(...asked);
        const refused = typeof answer === "object" && answer !== null && "ok" in answer && answer.ok === false;
        if (next?.after !== moment || refused) return answer;
        const { change } = next;
        next = undefined;
        await change();
        return answer;
      },
  };
}

const spaceOf = (member: string, type: string) => `at:space/${member}/${type}/3n3nuu23k2l2d`;
type SpaceWrite = { $type: string; collection: string; rkey: string; value?: unknown };

/** A repo or a space: records by path, each named by its content, and a head that moves with every commit. */
function memoryStore(gate: Faults, name: string) {
  const records = new Map<string, Record<string, unknown>>();
  const revs = new Map<string, string>();
  const place = name === "open" ? "a write to the repo" : "a write to a space";
  let head = 0;
  /** As a TID does, a later one sorts after an earlier one. */
  /** A TID, which counts in letters of its own (https://atproto.com/specs/tid). */
  const rev = () =>
    `3n3p${String(head)
      .padStart(9, "0")
      .replace(/\d/g, (digit) => "234567abcd".charAt(Number(digit)))}`;
  let keys = 0;
  let down = false;
  let missedPages = 0;
  let uploads = 0;
  let closedTo = false;
  let unreadable = false;
  let keepsCards = false;
  const ungranted = new Set<string>();
  let unanswered: string | undefined;
  let filesGone = false;
  let hasMetadata = false;
  let sentBack: typeof BLOB | typeof OTHER_BLOB | undefined;
  /** A collection whose listing ends early, at a page that does not say it is the last. */
  let endsEarly: string | undefined;
  let asked = 0;
  /** Paths whose record is larger than any answer may be. */
  const tooLarge = new Set<string>();
  let afterPage: (() => void) | undefined;
  let beforeRead: { readonly collection: string; readonly change: () => Promise<unknown> } | undefined;
  let afterRead: typeof beforeRead;
  const cid = (path: string) => recordCid(records.get(path));
  const copy = (path: string) => structuredClone(records.get(path) ?? null);
  const repo: CardRepo = {
    latestCommit: async () =>
      gate.away() ? { ok: false, failure: "pds_unreachable" } : { ok: true, cid: `${name}${head}`, rev: rev() },
    loadPage: async () => {
      await gate.answers();
      if (gate.away()) return { ok: false, failure: "pds_unreachable" };
      if (missedPages > 0) {
        missedPages -= 1;
        return { ok: false, failure: "pds_unreachable" };
      }
      if (closedTo) return { ok: false, failure: "scope_missing" };
      if (tooLarge.has(`${PAGE_COLLECTION}/self`)) return { ok: false, failure: "pds_unreachable" };
      const value = copy(`${PAGE_COLLECTION}/self`);
      const change = afterPage;
      afterPage = undefined;
      change?.();
      return { ok: true, value, ...(value === null ? {} : { cid: await recordCid(value) }) };
    },
    loadCard: async (_did, rkey) => {
      const path = `${CARD_COLLECTION}/${rkey}`;
      if (gate.away() || rkey === unanswered || tooLarge.has(path)) return { ok: false, failure: "pds_unreachable" };
      return records.has(path)
        ? { ok: true, value: copy(path), cid: await cid(path) }
        : { ok: false, failure: "not_found" };
    },
    listRecords: async (_did, collection, _until, clearEnd) => {
      if (collection === IMAGE_COLLECTION) asked += 1;
      // One record too large fails its whole listing (libs/atproto/listing.test.ts).
      if (gate.away() || [...tooLarge].some((path) => path.startsWith(`${collection}/`)))
        return { ok: false, failure: "pds_unreachable" };
      if (endsEarly === collection)
        return clearEnd ? { ok: false, failure: "pds_unreachable" } : { ok: true, records: [] };
      return {
        ok: true,
        records: await Promise.all(
          [...records.keys()]
            .filter((path) => path.startsWith(`${collection}/`))
            .map(async (path) => ({
              rkey: path.slice(collection.length + 1),
              cid: await cid(path),
              value: copy(path),
            })),
        ),
      };
    },
    allocateRkey: () => `${name}${String((keys += 1))}`,
    uploadPicture: async (_did, bytes) => {
      uploads += 1;
      return { ok: true, file: sentBack ?? FILES.find((each) => each.bytes[0] === bytes[0])?.file ?? BLOB };
    },
    recordCid,
    applyWrites: async (_did, writes, swap) => {
      const refused = { ok: false, failure: "pds_unreachable" } as const;
      if (unreadable) return { ok: false, failure: "unconfirmed" };
      await gate.come(place);
      if (closedTo) return { ok: false, failure: "scope_missing" };
      if (down || gate.away()) return refused;
      if (keepsCards && writes.some((write) => write.op === "delete")) return { ok: false, failure: "failed" };
      return gate.write<Awaited<ReturnType<CardRepo["applyWrites"]>>>(
        async () => {
          if (swap !== `${name}${head}`) return { ok: false, failure: "conflict" };
          head += 1;
          const kept = writes.filter((write) => write.op !== "delete");
          for (const write of writes) {
            const path = `${write.collection}/${write.rkey}`;
            if (write.op === "delete") records.delete(path);
            else {
              records.set(path, structuredClone(write.record));
              revs.set(path, rev());
            }
          }
          const cids = kept.map(async ({ collection, rkey }) => ({
            rkey,
            cid: await cid(`${collection}/${rkey}`),
          }));
          return { ok: true, records: await Promise.all(cids) };
        },
        () => refused,
      );
    },
  };
  /**
   * The member's personal space as the PDS keeps it: a batch is taken or refused as a whole, by which records are there
   * when it arrives and never by when it was sent (com.atproto.space.applyWrites). The store's own adapter talks to it.
   */
  const answer = (error: string, status: number) => Response.json({ error, message: error }, { status });
  let address = "";
  const apply = async (writes: readonly SpaceWrite[]) => {
    const there = new Set(records.keys());
    for (const { $type, collection, rkey } of writes) {
      const [path, creates] = [`${collection}/${rkey}`, $type.endsWith("#create")];
      if (there.has(path) === creates) return answer(creates ? "RecordAlreadyExists" : "RecordNotFound", 400);
      if ($type.endsWith("#delete")) there.delete(path);
      else there.add(path);
    }
    head += 1;
    const results: { uri?: string; cid?: string }[] = [];
    for (const { $type, collection, rkey, value } of writes) {
      const path = `${collection}/${rkey}`;
      if ($type.endsWith("#delete")) {
        records.delete(path);
        results.push({});
        continue;
      }
      records.set(path, structuredClone(value as Record<string, unknown>));
      revs.set(path, rev());
      results.push({ uri: `${address}/${path}`, cid: await cid(path) });
    }
    return Response.json({ results });
  };
  const read = async (collection: string, rkey: string): Promise<PublicRecordRead> => {
    if (gate.away()) return { ok: false, reason: "unavailable" };
    if (beforeRead?.collection === collection) {
      const { change } = beforeRead;
      beforeRead = undefined;
      await change();
    }
    const path = `${collection}/${rkey}`;
    const found: PublicRecordRead = records.has(path)
      ? { ok: true, value: copy(path) }
      : { ok: false, reason: "not_found" };
    if (afterRead?.collection === collection) {
      const { change } = afterRead;
      afterRead = undefined;
      await change();
    }
    return found;
  };
  const serve = async (path: string, init: { body?: unknown }): Promise<Response> => {
    const url = new URL(path, "https://pds.test");
    await gate.answers();
    if (gate.away()) return answer("InternalServerError", 503);
    switch (url.pathname) {
      case "/xrpc/com.atproto.space.listSpaces":
        address = spaceOf(url.searchParams.get("spaceDid") ?? "", url.searchParams.get("spaceType") ?? "");
        return Response.json({ spaces: [{ space: address }] });
      case "/xrpc/com.atproto.space.getSpace":
        return spaceAnswer(url.searchParams.get("space"));
      case "/xrpc/com.atproto.space.getLatestCommit":
        return Response.json({ commit: { rev: spaceRev(head) } });
      case "/xrpc/com.atproto.space.listRecords": {
        const collection = `${url.searchParams.get("collection")}/`;
        const listed = [...records].filter(([at]) => at.startsWith(collection));
        return Response.json({
          records: await Promise.all(
            listed.map(async ([at, value]) => ({ rkey: at.slice(collection.length), cid: await cid(at), value })),
          ),
        });
      }
      case "/xrpc/com.atproto.space.getRecord": {
        const [collection, rkey] = [url.searchParams.get("collection") ?? "", url.searchParams.get("rkey") ?? ""];
        if (tooLarge.has(`${collection}/${rkey}`)) return answer("InternalServerError", 503);
        const found = await read(collection, rkey);
        if (!found.ok) return answer("RecordNotFound", 400);
        const uri = `${address}/${collection}/${rkey}`;
        return Response.json({ uri, cid: await recordCid(found.value), value: found.value });
      }
      case "/xrpc/com.atproto.space.applyWrites": {
        await gate.come(place);
        const { writes } = JSON.parse(init.body as string) as { writes: SpaceWrite[] };
        if (closedTo || writes.some((write) => ungranted.has(write.collection)))
          return answer("ScopeMissingError", 403);
        if (down) return answer("InternalServerError", 503);
        const takesAway = ({ $type, collection }: SpaceWrite) =>
          $type.endsWith("#delete") && collection !== "sh.unset.fence";
        if (keepsCards && writes.some(takesAway)) return answer("InvalidRequest", 400);
        return gate.write(
          () => apply(writes),
          () => answer("InternalServerError", 503),
        );
      }
      default:
        return answer("MethodNotImplemented", 501);
    }
  };
  const call: PdsCall = async (_context, by, op) => {
    try {
      return {
        kind: "ok",
        value: await op(
          { fetchHandler: serve } as unknown as Parameters<typeof op>[0],
          memberClient({ fetchHandler: serve }, by),
        ),
      };
    } catch (error) {
      if (error instanceof Gone) throw error;
      const { status, error: xrpcError } = error as { status?: number; error?: string };
      if (status === 403) return { kind: "scope_missing" };
      if (status === 400) return { kind: "rejected", xrpcError: xrpcError ?? "", status };
      return { kind: "transient", code: "pds_unavailable" };
    }
  };
  const space = createSpaceCardRepo(call);
  const inSpace: SpaceCardRepo = {
    ...repo,
    revision: (did) => space.revision(did),
    refuseLate: (did) => space.refuseLate(did),
    asOne: (reads) => space.asOne(reads),
    latestCommit: (did) => space.latestCommit(did),
    applyWrites: (...args) => space.applyWrites(...args),
  };
  return {
    repo: name === "closed" ? inSpace : repo,
    /** The same, as the member's personal space is read. */
    spaceRepo: inSpace,
    /** Calls to the PDS for this space, as its adapters make them. */
    call,
    records,
    /** How many picture files were sent here, whether a record uses them or not. */
    uploads: () => uploads,
    cid,
    put(path: string, value: Record<string, unknown>) {
      head += 1;
      records.set(path, value);
      revs.set(path, rev());
    },
    /** The records as they stand, each at the revision that wrote it, as the indexer is told of them. */
    events: (): Events =>
      new Map(
        [...records].map(([path, value]) => [path, { value: structuredClone(value), rev: revs.get(path) ?? "" }]),
      ),
    setDown: (now: boolean) => {
      down = now;
    },
    /** Whether a commit that deletes anything of the member's is refused, with nothing written. */
    refuseDeletes: (now: boolean) => {
      keepsCards = now;
    },
    /** Whether a commit writes nothing, and gets an answer that does not say so. */
    answerUnreadably: (now: boolean) => {
      unreadable = now;
    },
    /** The next `times` reads of the page get no answer. */
    missPages: (times: number) => {
      missedPages = times;
    },
    /** Reads of this card's own record get no answer. */
    missCard: (rkey?: string) => {
      unanswered = rkey;
    },
    /** The record at `path` is larger than any answer may be, or, with none given, every one can be read again. */
    outgrow: (path?: string) => {
      if (path === undefined) tooLarge.clear();
      else tooLarge.add(path);
    },
    outgrown: (path: string) => tooLarge.has(path),
    /** The member signed in before the app asked to write `collection` in their space. */
    signedInBefore: (collection: string) => {
      ungranted.add(collection);
    },
    /** The member signed in again, with everything the app asks for now. */
    signedInAgain: () => {
      ungranted.clear();
    },
    /** Whether the member's sign-in lacks the permission this store needs. */
    withoutPermission: (now = true) => {
      closedTo = now;
    },
    /** Whether the picture files are gone, though their records are there. */
    loseFiles: (now = true) => {
      filesGone = now;
    },
    /** The first picture's file carries metadata, which no reader of this store is given. */
    withMetadata: () => {
      hasMetadata = true;
    },
    /** Every file sent here is stored as `file` from now on. */
    storeAs: (file: typeof OTHER_BLOB) => {
      sentBack = file;
    },
    /** The listing of `collection` ends before its first record, without saying that it is the end; with none given, no more. */
    endEarly: (collection?: string) => {
      endsEarly = collection;
    },
    /** How often the pictures here were listed. */
    pictureListings: () => asked,
    /** `change` happens at the PDS right after the page is read next, by another app. */
    afterNextPage: (change: () => void) => {
      afterPage = change;
    },
    /** `change` happens just before a reader's next read of a record in `collection`. */
    beforeNextRead: (collection: string, change: () => Promise<unknown>) => {
      beforeRead = { collection, change };
    },
    /** `change` happens once a reader has got its next record in `collection`, and before it goes on. */
    afterNextRead: (collection: string, change: () => Promise<unknown>) => {
      afterRead = { collection, change };
    },
    read,
    image: async (_did: string, rkey: string, version: string) => {
      const path = `${IMAGE_COLLECTION}/${rkey}`;
      const kept = FILES.find(({ file }) => isDeepStrictEqual(records.get(path)?.image, file))?.bytes ?? BYTES;
      if (gate.away()) return { ok: false as const, reason: "unavailable" as const };
      if (filesGone) return { ok: false as const, reason: "not_found" as const };
      return records.has(path) && (await cid(path)) === version
        ? {
            ok: true as const,
            bytes: hasMetadata && kept === BYTES ? CLEAN_BYTES : kept,
            pixels: { width: 4, height: 3 },
          }
        : { ok: false as const, reason: "not_found" as const };
    },
    /** The address of each picture held, as a card names it. */
    pictures: async () =>
      Promise.all(
        [...records.keys()]
          .filter((path) => path.startsWith(IMAGE_COLLECTION))
          .map(async (path) => `${path.split("/")[1]}/${await cid(path)}`),
      ),
  };
}
type Store = ReturnType<typeof memoryStore>;
type Events = ReadonlyMap<string, { readonly value: Record<string, unknown>; readonly rev: string }>;

type Card = {
  readonly rkey: string;
  readonly text: string;
  readonly level?: string;
  readonly picture?: true;
};
type Shown = {
  readonly text?: string;
  readonly images?: readonly { readonly alt: string }[];
  readonly rkey?: string;
  readonly cid?: string;
  readonly visibility?: string;
  readonly unfinished?: string;
};
const textOf = (card: Shown) => card.text ?? card.images?.[0]?.alt ?? "";

async function fill(owner: Did, store: Store, cards: readonly Card[]) {
  for (const { rkey, text, picture } of cards) {
    if (picture === true)
      store.put(`${IMAGE_COLLECTION}/pic`, {
        $type: IMAGE_COLLECTION,
        image: BLOB,
        aspectRatio: { width: 4, height: 3 },
        createdAt: NOW,
      });
    const image = async () => ({
      image: {
        uri: `at://${owner}/${IMAGE_COLLECTION}/pic`,
        cid: await store.cid(`${IMAGE_COLLECTION}/pic`),
      },
      alt: text,
    });
    store.put(`${CARD_COLLECTION}/${rkey}`, {
      $type: CARD_COLLECTION,
      content:
        picture === true
          ? { $type: "sh.unset.card.pictures", images: [await image()] }
          : { $type: "sh.unset.md.defs#document", text },
    });
  }
  store.put(`${PAGE_COLLECTION}/self`, {
    $type: PAGE_COLLECTION,
    createdAt: NOW,
    visibility: "public",
    cards: cards.map(({ rkey, level }) => ({
      uri: `at://${owner}/${CARD_COLLECTION}/${rkey}`,
      ...(level === undefined ? {} : { visibility: level }),
    })),
  });
}

/** Where each page's level is kept for the authorizer, and what it then answers. */
type Levels = {
  readonly facts: { recordProfileVisibility(member: Did, level: ProfileVisibility): Promise<void> };
  readonly authorizer: Pick<Authorizer, "may">;
};
/** The authorizer's part in short: everyone may view a page but one only for its owner. */
function memoryLevels(): Levels {
  const levels = new Map<string, ProfileVisibility>();
  return {
    facts: { recordProfileVisibility: async (member, level) => void levels.set(member, level) },
    authorizer: {
      may: async (principal, _action, resource) => {
        const owner = [...levels].find(([member]) => JSON.stringify(resource).includes(member));
        const own = owner !== undefined && JSON.stringify(principal).includes(owner[0]);
        return own || owner?.[1] !== "owner-only" ? "allow" : "deny";
      },
    },
  };
}

/** The last look, which reads one moment, with a change made right after that moment. */
function changedAfter(lastLook: LastLooks["lastLook"]) {
  let change: (() => Promise<unknown>) | undefined;
  return {
    plan: (made: () => Promise<unknown>) => {
      change = made;
    },
    lastLook: async (owner: Did, reader: Did | undefined) => {
      const seen = await lastLook(owner, reader);
      const made = change;
      change = undefined;
      await made?.();
      return seen;
    },
  };
}

/** One member with a public page of `cards`, behind the internal API and the page job's pass. */
async function world(cards: readonly Card[], levels: Levels = memoryLevels()) {
  members += 1;
  const LETTERS = "bcdefghijklmnopqrstuvwxyz234567";
  const letter = (place: number) => LETTERS[Math.floor(members / 31 ** place) % 31];
  const owner = did(`owner${letter(2)}${letter(1)}${letter(0)}`);
  const gate = faults();
  const [open, closed] = [memoryStore(gate, "open"), memoryStore(gate, "closed")];
  const spaces = {
    followers: memoryStore(gate, "followers"),
    friends: memoryStore(gate, "friends"),
    chosen: memoryStore(gate, "chosen"),
  };
  let locks = lockPool;
  const levelTimes = { turnMs: 15_000, waitMs: 18_000, answerMs: 22_000, leaseMs: 3_000 };
  /** Those who asked for the page's lease and do not have it yet. */
  let waiting = 0;
  const lease = createPageLease((member, work, onLost) => {
    waiting += 1;
    const hold = leaseOn({ pool: locks, log: silent }, LockNamespace.pageAudience, {
      waitMs: 10_000,
      // A holder that lost its lease keeps this process's line until it notices, within a third of this.
      leaseMs: levelTimes.leaseMs,
    });
    return hold(
      member,
      (ask) => {
        waiting -= 1;
        return work(ask);
      },
      onLost,
    );
  });
  /** `repo` as the page's own code reaches it: it may stop before a write, and only then asks whether it holds the lock. */
  const guarded = <R extends CardRepo>(repo: R): R => {
    const held = lease.guard(repo);
    return {
      ...held,
      applyWrites: async (...args) => {
        await gate.come("before a write");
        return held.applyWrites(...args);
      },
    };
  };
  const cardStores = {
    // As wiring/page-cards.ts makes it; the changes on record are wired below.
    public: noted(guarded(open.repo), {
      of: (...did) => narrowings.of(...did),
      begin: (...asked) => narrowings.begin(...asked),
      update: (...to) => narrowings.update(...to),
      clear: (...ended) => narrowings.clear(...ended),
      sending: (...sent) => narrowings.sending(...sent),
      sentOn: (...did) => narrowings.sentOn(...did),
      known: (...did) => narrowings.known(...did),
      behind: (...at) => narrowings.behind(...at),
    }),
    private: guarded(closed.spaceRepo),
  };
  const audiences = {
    followers: guarded(spaces.followers.repo),
    friends: guarded(spaces.friends.repo),
    chosen: guarded(spaces.chosen.repo),
  };
  await fill(
    owner,
    open,
    cards.filter((card) => card.level === undefined),
  );
  await fill(
    owner,
    closed,
    cards.filter((card) => card.level !== undefined),
  );
  open.put(`${PROFILE_COLLECTION}/self`, {
    $type: PROFILE_COLLECTION,
    displayName: "Owner",
  });

  /** The index as the public repo stands, or as `records` say, each seen as it was written. */
  const index = async (records: Events = open.events()) => {
    const rows = await Promise.all(
      [...records].map(async ([path, { value, rev }]) => {
        const [collection, rkey] = path.split("/");
        const cid = await recordCid(value);
        return `('${owner}', '${collection}', '${rkey}', '${cid}', '${rev}', '${JSON.stringify(value)}', '${rev}', true)`;
      }),
    );
    await sql(`DELETE FROM appview.record WHERE did = '${owner}';
      INSERT INTO appview.record (did, collection, rkey, cid, rev, value, since_rev, seen_live) VALUES ${rows.join(", ")}`);
  };
  await sql(`INSERT INTO appview.account (did, handle, active, status, updated_at)
    VALUES ('${owner}', 'owner${members}.test', true, 'active', now())`);
  await index();

  const stored = createPageNarrowings(pool);
  const noAnswer = (): never => {
    throw new Error("no answer");
  };
  const ours = async <T>(write: () => Promise<T>): Promise<T> => {
    await gate.come("a write to our own stores");
    return gate.write(write, noAnswer);
  };
  const levelTurns = createLevelTurns({
    lease,
    narrowings: stored,
    write: (change) => ours(() => change(stored)),
    record: (...asked) => ours(() => recordLevel(pool, ...asked)),
    taken: async (member) =>
      ((await pool`SELECT 1 FROM app.work_lease WHERE key = ${member} AND expires_at > clock_timestamp()`) as unknown[])
        .length > 0,
    times: levelTimes,
    shownLevel: (member, card) => profiles.shownLevel(member, card),
  });
  const narrowings: Narrowings = { ...levelTurns.narrowings, begin: lease.only(levelTurns.narrowings.begin) };
  const pages = createProfileVisibility({
    active: async () => true,
    store: cardStores.public,
    facts: {
      readingNow: async () => NOW as ReadAt,
      narrowProfileVisibility: async () => true,
      recordProfileVisibility: lease.only((member: Did, level: ProfileVisibility, _readAt: ReadAt) =>
        ours(() => levels.facts.recordProfileVisibility(member, level)),
      ),
    },
    narrowings,
    shownLevel: (member, card) => profiles.shownLevel(member, card),
    now: () => NOW,
    pause: async () => undefined,
  });
  const unpublished = createPageUnpublished(pool);
  const copies = recordedCopies({
    active: () => Promise.resolve(true),
    unpublished: {
      ...unpublished,
      expect: (member) => ours(() => unpublished.expect(member)),
      clear: (...args) => ours(() => unpublished.clear(...args)),
    },
    publish: (member) =>
      publishPage(member, {
        pages,
        narrowings,
        private: closed.repo,
        audiences,
        refuseLate: () => closed.spaceRepo.refuseLate(member),
        active: async () => true,
      }),
    withdraw: (member) => withdrawAudience(member, audiences),
    moveLoose: async (member, known) => {
      const files = pictureFiles({ public: open.image, private: closed.image });
      const { ended, unfit, unread } = await moveLoosePictures(
        { stores: cardStores, files, narrowings },
        member,
        known,
      );
      return { ended: lease.held() ? ended : "later", unfit, unread };
    },
    loose: (member, last) => loosePictures({ stores: cardStores, narrowings }, member, last),
  });
  const { publish, withdraw } = copies;
  if (!(await lease.run(owner, () => publish(owner)))) throw new Error("not published");

  const meanwhile = interruptions();
  let turnBegan: (() => Promise<unknown>) | undefined;
  /** The member's profile record, at the same PDS. */
  const avatarStore: ProfileStore = {
    load: meanwhile.at("the profile record", async () =>
      gate.away()
        ? { ok: false, failure: "pds_unreachable" }
        : { ok: true, value: open.records.get(`${PROFILE_COLLECTION}/self`) ?? null, cid: null },
    ),
    save: async (_did, build) => {
      if (gate.away()) return { ok: false, failure: "pds_unreachable" };
      const built = build(open.records.get(`${PROFILE_COLLECTION}/self`) ?? null, null);
      if (built.ok) open.put(`${PROFILE_COLLECTION}/self`, built.record);
      return built.ok ? { ok: true, cid: "cid" } : built;
    },
  };
  const blocked = new Set<Did>();
  let mayAsk: () => Promise<"yes" | "never"> = async () => "yes";
  const profiles: ReturnType<typeof createPublicProfiles> = createPublicProfiles(
    online({
      index: createAppviewIndex(pool),
      covers: () => true,
      narrowings: stored,
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.host === "plc.test")
          return Response.json({
            "@context": ["https://www.w3.org/ns/did/v1"],
            id: decodeURIComponent(url.pathname.slice(1)),
            alsoKnownAs: [],
            service: [
              {
                id: "#atproto_pds",
                type: "AtprotoPersonalDataServer",
                serviceEndpoint: "https://pds.test",
              },
            ],
          });
        if (gate.away()) throw new TypeError("connection refused");
        const [collection, rkey] = [url.searchParams.get("collection") ?? "", url.searchParams.get("rkey") ?? ""];
        if (open.outgrown(`${collection}/${rkey}`)) return new Response(new Uint8Array(ATPROTO_RESPONSE_MAX_BYTES + 1));
        if (url.pathname.endsWith("getLatestCommit")) {
          const at = await open.repo.latestCommit(owner);
          return Response.json({ ...at, cid: await recordCid({}) });
        }
        const found = await open.read(collection, rkey);
        return found.ok
          ? Response.json({
              uri: `at://${owner}/${collection}/${rkey}`,
              cid: await open.cid(`${collection}/${rkey}`),
              value: found.value,
            })
          : Response.json({ error: "RecordNotFound" }, { status: 400 });
      },
    }),
  );
  const spacePages = createAudiencePages(() => ({
    read: async (viewer, space, _owner, collection, rkey) => {
      const audience = space.split("/")[2]?.replace("sh.unset.space.", "") as Audience;
      if (!ADMITTED[audience].includes(viewer)) return { ok: false, reason: "forbidden" };
      // Someone else's record too large reads as none (libs/atproto/space-reader.test.ts).
      if (spaces[audience].outgrown(`${collection}/${rkey}`)) return { ok: false, reason: "not_found" };
      if (gate.away()) return { ok: false, reason: "unavailable" };
      const found = await spaces[audience].read(collection, rkey);
      return found.ok ? { ok: true, value: found.value, cid: null } : { ok: false, reason: "not_found" };
    },
  }));
  const authorizer = {
    may: meanwhile.at("a decision", (...asked: Parameters<Authorizer["may"]>) => levels.authorizer.may(...asked)),
  };
  const real = createPublicPages({ authorizer, standings: createStandings(pool) });
  const look = changedAfter(stored.lastLook);
  const api = internalApi(
    testDeps({
      sessions: {
        current: async (headers) => {
          const token = headers.get("authorization")?.slice("Bearer ".length);
          return token === undefined ? null : ({ did: token as Did, sessionId: "s" } as never);
        },
      },
      authorizer,
      publicPages: { mayOpen: (member) => real.mayOpen(member), readsAs: (reader) => real.readsAs(reader) },
      publicProfiles: {
        read: meanwhile.at("the page", (...asked: Parameters<typeof profiles.read>) => profiles.read(...asked)),
      },
      narrowings: {
        ...narrowings,
        of: async (member) => {
          const change = lease.held() ? turnBegan : undefined;
          if (change !== undefined) turnBegan = undefined;
          await change?.();
          return stored.of(member);
        },
        lastLook: look.lastLook,
      },
      dropAvatar: dropAvatarIn(avatarStore),
      shownLevel: (...asked) => profiles.shownLevel(...asked),
      pages,
      cards: cardStores.public,
      privateCards: cardStores.private,
      audiences: { ...copies, run: levelTurns.run, choose: levelTurns.choose, held: lease.held },
      pageChanges: { enqueue: async () => undefined },
      libraryImages: {
        read: meanwhile.at("the picture's file", open.image),
        readStored: open.image,
        readAvatar: meanwhile.at("the avatar's file", async (_owner, cid) => {
          const chosen = chosenAvatar(open.records.get(`${PROFILE_COLLECTION}/self`));
          return chosen === undefined || (cid !== undefined && cid !== chosen)
            ? { ok: false, reason: "not_found" }
            : { ok: true, bytes: BYTES };
        }),
      },
      privateImages: { read: meanwhile.at("the picture's file", closed.image) },
      images: {
        ...testDeps().images,
        draft: async () => ({ webp: BYTES, width: 4, height: 3, saved: async () => undefined }),
      },
      pictureServers: { mayAsk: () => mayAsk() },
      discoverability: {
        get: async () => ({ searchEngines: true, aiSearch: false, title: "Found by this", description: "" }),
      },
      privatePages: {
        read: meanwhile.at("the private cards", (...asked) => createPrivatePages(closed.call).read(...asked)),
      },
      audiencePages: {
        read: meanwhile.at("an audience's cards", (...asked: Parameters<typeof spacePages.read>) =>
          spacePages.read(...asked),
        ),
      },
      graph: {
        ...testDeps().graph,
        safety: async (_owner, viewer) => ({
          ok: true,
          value: { blocked: blocked.has(viewer), muted: false },
        }),
        side: async (viewer, _owner, kind) => ({
          ok: true,
          value: viewer === VIEWERS[kind === "follow" ? "follower" : "friend"] ? "accepted" : "none",
        }),
      },
    }),
  );
  const ask = async (viewer: Did | null, path: string, method = "GET", body?: unknown) => {
    const response = await api.handle(
      new Request(`http://backend${path}`, {
        method,
        headers: {
          ...(viewer === null ? {} : { authorization: `Bearer ${viewer}` }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const json = response.headers.get("content-type")?.includes("json") === true;
    return {
      status: response.status,
      body: json ? ((await response.json()) as Record<string, unknown>) : {},
    };
  };
  const seen = async (viewer: Viewer, query = "", as = VIEWERS[viewer]) => {
    const { status, body } = await ask(as, `/users/${owner}/profile${query}`);
    if (status !== 200) throw new Error(`the page answered ${status} ${JSON.stringify(body)}`);
    return (body.cards as Shown[]).map(textOf).toSorted();
  };
  /** One pass of the page job. */
  let active = true;
  const finish = () => {
    locks = workerLockPool;
    const pass = levelTurns.run(owner, () =>
      finishPage(
        {
          moves: {
            stores: cardStores,
            files: pictureFiles({ public: open.image, private: meanwhile.at("the picture's file", closed.image) }),
            narrowings,
            withdraw,
            expect: copies.expect,
            now: () => NOW,
            held: lease.held,
          },
          pages,
          ...copies,
          active: async () => active,
          dropAvatar: dropAvatarIn(avatarStore),
        },
        owner,
      ),
    );
    locks = lockPool;
    return pass;
  };
  return {
    owner,
    gate,
    open,
    closed,
    spaces,
    index,
    ask: (path: string, method?: string, body?: unknown) => ask(owner, path, method, body),
    askAs: (viewer: Viewer, path: string) => ask(VIEWERS[viewer], path),
    seen,
    /** Makes `change` right after the moment the next last look reads. */
    afterLook: look.plan,
    /** Makes `change` in the middle of the next request that gets this far. */
    during: (after: Moment, change: () => Promise<unknown>) => meanwhile.plan(after, change),
    /** Makes `change` once the next turn on the page has begun, before that turn writes anything. */
    atTurn: (change: () => Promise<unknown>) => {
      turnBegan = change;
    },
    /** What our own database says of the account from now on. */
    stand: (now: "hidden" | "no answer") => {
      mayAsk = async () => (now === "hidden" ? "never" : noAnswer());
    },
    block: (viewer: "stranger" | "follower" | "friend") => blocked.add(VIEWERS[viewer]),
    /** Whether the page says it is kept from `viewer`. */
    restricted: async (viewer: Viewer) =>
      (await ask(VIEWERS[viewer], `/users/${owner}/profile`)).body.restricted === true,
    preview: (as: string) => seen("visitor", `?as=${as}`, owner),
    everyone: async () =>
      Object.fromEntries(
        await Promise.all((Object.keys(VIEWERS) as Viewer[]).map(async (each) => [each, await seen(each)] as const)),
      ) as unknown as Views,
    /** Whether `viewer` is given any picture the member has, in the repo or the space. */
    pictures: async (viewer: Viewer) => {
      const addresses = [...(await open.pictures()), ...(await closed.pictures())];
      const answers = await Promise.all(
        addresses.map((address) => ask(VIEWERS[viewer], `/users/${owner}/images/${address}`)),
      );
      return answers.some((answer) => answer.status !== 404);
    },
    /** What the member's own editor and settings show. */
    own: async () => {
      const [documents, page] = [await ask(owner, "/me/page/documents"), await ask(owner, "/me/page")];
      if (documents.status !== 200 || page.status !== 200) throw new Error("the member cannot read their page");
      return {
        cards: documents.body.cards as Shown[],
        versions: (documents.body.versions ?? []) as Shown[],
        page: page.body as { visibility: string; unfinished?: string },
      };
    },
    /** The changes on record, each as its card and the level it holds others to. */
    /** What a sign-in does for the page (wiring/sign-in-follow-ups.ts). */
    signIn: async () => {
      await finish();
      return levelTurns.run(owner, () => publish(owner));
    },
    /** Whether a publication is still on record as owed. */
    owes: async () => (await unpublished.owed(owner)) !== null,
    recorded: async () => (await stored.of(owner)).map((each) => [each.card, each.level, each.state]),
    finish,
    /** Whether the member's account is active, as the page job is told. */
    setActive: (now: boolean) => {
      active = now;
    },
    levelTimes,
    /** Takes every connection leases are asked for on, until the function it gives is called. */
    noLeases: async () => {
      const { connections } = queuesFor(lockPool);
      const taken = await Promise.all(
        Array.from({ length: lockPool.options.max ?? 0 }, () => takePlace(connections, 1_000)),
      );
      return () => {
        for (const leave of taken) leave();
      };
    },
    /** The page job some hours on: it looks for what was left undone, and works only on a page it finds. */
    look: async () => {
      await sql(`UPDATE app.page_unpublished SET since = since - interval '2 hours' WHERE did = '${owner}';
        UPDATE app.page_narrowing SET due_at = due_at - interval '2 hours' WHERE did = '${owner}';
        UPDATE appview.page_change SET due_at = due_at - interval '2 hours' WHERE did = '${owner}'`);
      await stored.wake();
      await unpublished.wake();
      const queue = createPageChanges(pool);
      const change = await queue.begin(owner);
      if (change !== null && (await finish()) === "done") await queue.done(change);
      return change !== null;
    },
    /** Tap's events for `records`, taken by the indexer; `resynced`: each at the repo's revision now, as a resync sends them. */
    deliver: async (records: Events, resynced?: "resynced") => {
      const head = await open.repo.latestCommit(owner);
      const now = head.ok ? (head.rev ?? "") : "";
      const reader = await createIndexWriter(indexer).takeTurn(async () => true);
      for (const [path, { value, rev }] of records) {
        const [collection = "", rkey = ""] = path.split("/");
        const write = { action: "create", cid: await recordCid(value), value } as const;
        const at = resynced === undefined ? rev : now;
        await reader.apply({ id: 1, type: "record", did: owner, collection, rkey, rev: at, write });
      }
    },
    /** Resolves once someone waits for the page's lock. */
    lockWanted: async () => {
      while (waiting === 0) await Bun.sleep(5);
    },
    /** Ends the page's lease, as when its holder slept for longer than it lasts; whoever asks next has it. */
    cutLock: () => sql(`UPDATE app.work_lease SET expires_at = now() WHERE key = '${owner}'`),
  };
}
type World = Awaited<ReturnType<typeof world>>;

const SECRET = "secret";
const OTHER = "other";
const secretOf = async (w: World) => (await w.own()).cards.find((card) => card.rkey === SECRET);
/** `cid`: the version the member saw, read now when left out. */
const setCard = async (w: World, visibility: string | null, keep?: true, cid?: string) =>
  w.ask(`/me/page/cards/${SECRET}/visibility`, "PUT", {
    cid: cid ?? (await secretOf(w))?.cid,
    visibility,
    ...(keep === undefined ? {} : { keep }),
  });
const setPage = (w: World, visibility: string) => w.ask("/me/page", "PATCH", { visibility });

type Change = {
  readonly name: string;
  readonly cards: readonly Card[];
  readonly ask: (w: World, cid?: string) => ReturnType<World["ask"]>;
  /** Whether the member's own routes say the change is what holds now. */
  readonly holds: (w: World) => Promise<boolean>;
  readonly after: Views;
};
const cardAt = (level: string) => async (w: World) => (await secretOf(w))?.visibility === level;
const onlyOther: Views = {
  visitor: [OTHER],
  stranger: [OTHER],
  follower: [OTHER],
  friend: [OTHER],
};
const toFriends: Views = { ...onlyOther, friend: [OTHER, SECRET] };
const CHANGES: readonly Change[] = [
  {
    name: "a public card with a picture, now only for the member",
    cards: [
      { rkey: SECRET, text: SECRET, picture: true },
      { rkey: OTHER, text: OTHER },
    ],
    ask: (w, cid) => setCard(w, "only-me", undefined, cid),
    holds: cardAt("only-me"),
    after: onlyOther,
  },
  {
    name: "a public card, now for friends",
    cards: [
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER },
    ],
    ask: (w, cid) => setCard(w, "friends", undefined, cid),
    holds: cardAt("friends"),
    after: toFriends,
  },
  {
    name: "a card for followers, now for friends",
    cards: [
      { rkey: SECRET, text: SECRET, level: "followers" },
      { rkey: OTHER, text: OTHER },
    ],
    ask: (w, cid) => setCard(w, "friends", undefined, cid),
    holds: cardAt("friends"),
    after: toFriends,
  },
  {
    name: "a public page, now only for the member",
    cards: [
      { rkey: SECRET, text: SECRET, picture: true },
      { rkey: OTHER, text: OTHER, level: "followers" },
    ],
    ask: (w) => setPage(w, "only-me"),
    holds: async (w) => (await w.own()).page.visibility === "only-me",
    after: { visitor: [], stranger: [], follower: [], friend: [] },
  },
  {
    name: "a public page whose cards leave together, now only for the member",
    cards: [
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER },
    ],
    ask: (w) => setPage(w, "only-me"),
    holds: async (w) => (await w.own()).page.visibility === "only-me",
    after: { visitor: [], stranger: [], follower: [], friend: [] },
  },
];

/** What `now` shows anyone beyond `most`. */
const beyond = (now: Views, most: Views) =>
  (Object.keys(VIEWERS) as Viewer[]).flatMap((viewer) =>
    now[viewer].filter((text) => !most[viewer].includes(text)).map((text) => `${viewer}: ${text}`),
  );
const texts = async (w: World) => {
  const { cards, versions } = await w.own();
  return [...cards, ...versions].map(textOf);
};
/** What the member is told is still open. */
const unfinished = async (w: World) => {
  const { cards, page } = await w.own();
  return [page.unfinished, ...cards.map((card) => card.unfinished)].filter((each) => each !== undefined);
};
/** The worker's passes, with the index catching up after each. */
const settle = async (w: World) => {
  for (let pass = 0; pass < 4; pass += 1) {
    await w.finish();
    await w.index();
  }
};
const FAULTS: readonly Fault[] = ["is refused", "lands but its answer is lost", "is the process's last"];

describe.each(CHANGES)("$name", ({ cards, ask, holds, after }) => {
  /** Runs `check` for each write of `run` that `fault` can hit, until one run goes by untouched. */
  const eachWrite = async (
    fault: Fault,
    begin: () => Promise<World>,
    run: (w: World) => Promise<unknown>,
    check: (w: World, answer: unknown, at: number) => Promise<void>,
  ) => {
    let at = 1;
    for (; at < 60; at += 1) {
      const w = await begin();
      w.gate.plan(at, fault);
      const answer = await run(w).catch(() => undefined);
      w.gate.clear();
      if (!w.gate.hit()) break;
      try {
        await check(w, answer, at);
      } catch (error) {
        throw new Error(`write ${at} ${fault}: ${error instanceof Error ? error.message : String(error)}`, {
          cause: error,
        });
      }
    }
    expect(at).toBeGreaterThan(3);
    expect(at).toBeLessThan(60);
  };
  /** Holds from now on: nobody it shuts out is given the card or its picture. */
  const shut = async (w: World, most: Views = after) => {
    expect(beyond(await w.everyone(), most)).toEqual([]);
    if (cards.some((card) => card.picture))
      for (const viewer of Object.keys(VIEWERS) as Viewer[])
        expect([viewer, await w.pictures(viewer)]).toEqual([viewer, false]);
  };
  const clean = async (w: World) => {
    expect(await unfinished(w)).toEqual([]);
    expect(await w.everyone()).toEqual(after);
    expect((await texts(w)).toSorted()).toEqual([OTHER, SECRET]);
    expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(false);
    expect(await w.open.pictures()).toEqual([]);
  };

  test("holds at once, while the index still has the old records, and leaves nothing behind", async () => {
    const w = await world(cards);
    expect((await ask(w)).status).toBe(200);
    expect(await w.everyone()).toEqual(after);
    await settle(w);
    await clean(w);
  });

  test.each(FAULTS)(
    "a write %s, and the worker finishes it",
    async (fault) => {
      const before = await (await world(cards)).everyone();
      await eachWrite(
        fault,
        () => world(cards),
        ask,
        async (w, answer) => {
          const told = (answer as { status: number } | undefined)?.status === 200;
          const held = await holds(w);
          expect(beyond(await w.everyone(), before)).toEqual([]);
          // Told it worked, or shown it as set, the member can rely on it.
          if (told) expect(held).toBe(true);
          if (held) await shut(w);
          expect(await texts(w)).toContain(SECRET);
          expect(await texts(w)).toContain(OTHER);
          await settle(w);
          if (held) await clean(w);
          else expect(await w.everyone()).toEqual(before);
        },
      );
    },
    60_000,
  );

  test("a read past its limit stops it only with the change recorded, and the worker finishes it", async () => {
    const before = await (await world(cards)).everyone();
    let recorded = 0;
    for (const store of ["open", "closed", "followers", "friends", "chosen"] as const) {
      for (const path of [`${PAGE_COLLECTION}/self`, `${CARD_COLLECTION}/outgrown`, `${IMAGE_COLLECTION}/outgrown`]) {
        const w = await world(cards);
        const at = store === "open" || store === "closed" ? w[store] : w.spaces[store];
        const seen = await secretOf(w);
        at.outgrow(path);
        const told = (await ask(w, seen?.cid)).status === 200;
        await w.finish();
        at.outgrow();
        const held = await holds(w);
        if (told) expect([store, path, held]).toEqual([store, path, true]);
        if (held) await shut(w);
        else expect([store, path, await w.everyone()]).toEqual([store, path, before]);
        if (held && (await unfinished(w)).length > 0) recorded += 1;
        await settle(w);
        if (held) await clean(w);
      }
    }
    expect(recorded).toBeGreaterThan(0);
  }, 60_000);

  test("a record too large to read shows nobody more, whichever it is", async () => {
    const w = await world(cards);
    await ask(w);
    for (const caughtUp of [false, true]) {
      if (caughtUp) await settle(w);
      // With nothing in the index, every public record is asked of the member's PDS.
      await sql(`DELETE FROM appview.record WHERE did = '${w.owner}'`);
      for (const store of [w.open, w.closed, ...Object.values(w.spaces)]) {
        for (const path of store.records.keys()) {
          store.outgrow(path);
          for (const viewer of Object.keys(VIEWERS) as Viewer[]) {
            const shown = await w.seen(viewer).catch((error: Error) => {
              expect(error.message).toMatch(/answered (404|502|503)/);
              return [];
            });
            expect([path, viewer, shown.filter((text) => !after[viewer].includes(text))]).toEqual([path, viewer, []]);
          }
          store.outgrow();
        }
      }
    }
  }, 60_000);

  test.each(FAULTS)(
    "a write of the worker's own %s, and its next pass finishes it",
    async (fault) => {
      const halfway = async () => {
        const w = await world(cards);
        for (const store of [w.open, w.closed]) store.setDown(true);
        await ask(w);
        for (const store of [w.open, w.closed]) store.setDown(false);
        expect(await holds(w)).toBe(true);
        return w;
      };
      await eachWrite(
        fault,
        halfway,
        (w) => w.finish(),
        async (w) => {
          await shut(w);
          expect(await texts(w)).toContain(SECRET);
          expect(await texts(w)).toContain(OTHER);
          await settle(w);
          await clean(w);
        },
      );
    },
    60_000,
  );

  test.each(FAULTS)(
    "a write %s, the member edits the card, and both versions are kept",
    async (fault) => {
      const edited = "secret, edited";
      const picture = cards.some((card) => card.picture);
      await eachWrite(
        fault,
        () => world(cards),
        ask,
        async (w) => {
          const held = await holds(w);
          const card = await secretOf(w);
          const edit = picture ? { restyle: true, surface: "plain" } : { text: edited, audience: "public" };
          const saved = await w.ask("/me/page/documents", "PATCH", {
            documents: [{ rkey: SECRET, cid: card?.cid, ...edit }],
          });
          expect(saved.body.saved).toHaveLength(1);
          const kept = picture ? SECRET : edited;
          const most = Object.fromEntries(
            Object.entries(after).map(([viewer, seen]) => [
              viewer,
              seen.flatMap((text) => (text === SECRET ? [SECRET, kept] : text)),
            ]),
          ) as unknown as Views;
          if (held) await shut(w, most);
          await settle(w);
          for (const each of [kept, OTHER]) expect(await texts(w)).toContain(each);
          if (!held) return;
          await shut(w, most);
          if ((await unfinished(w)).length === 0) return;
          // Asked, with both versions in front of them, and free to end it.
          expect(await unfinished(w)).toEqual(["conflict"]);
          expect((await w.own()).versions).toHaveLength(1);
          expect((await setCard(w, "only-me")).status).toBe(409);
          expect((await w.own()).versions).toHaveLength(1);
          expect((await setCard(w, "only-me", true)).status).toBe(200);
          await settle(w);
          expect(await unfinished(w)).toEqual([]);
          expect((await texts(w)).toSorted()).toEqual([OTHER, kept].toSorted());
          await shut(w, onlyOther);
        },
      );
    },
    60_000,
  );
});

/** Who the member's own page says may read each card, and as what. */
const promised = async (w: World): Promise<Views> => {
  const { cards } = await w.own();
  const levels: Record<Viewer, readonly (string | undefined)[]> = {
    visitor: [undefined],
    stranger: [undefined],
    follower: [undefined, "followers"],
    // A friend is let see what a follower may.
    friend: [undefined, "friends", "followers"],
  };
  return Object.fromEntries(
    (Object.keys(VIEWERS) as Viewer[]).map((viewer) => [
      viewer,
      cards
        .filter((card) => levels[viewer].includes(card.visibility))
        .map(textOf)
        .toSorted(),
    ]),
  ) as unknown as Views;
};

describe.each([
  {
    name: "the words of a card for friends",
    save: async (w: World) =>
      w.ask("/me/page/documents", "PATCH", {
        documents: [{ rkey: SECRET, cid: (await secretOf(w))?.cid, text: "new words" }],
      }),
    level: "friends",
  },
  { name: "a card for friends, now for followers", save: (w: World) => setCard(w, "followers"), level: "friends" },
  { name: "a private card, now for friends", save: (w: World) => setCard(w, "friends"), level: "only-me" },
])("a save of $name that ends half way", ({ save, level }) => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET, level },
    { rkey: OTHER, text: OTHER },
  ];

  test.each(FAULTS)(
    "because a write %s: each audience gets what the page says, without the member",
    async (fault) => {
      let behind = 0;
      let at = 1;
      for (; at < 60; at += 1) {
        const w = await world(CARDS);
        w.gate.plan(at, fault);
        await save(w).catch(() => undefined);
        w.gate.clear();
        if (!w.gate.hit()) break;
        await w.index();
        if (!isDeepStrictEqual(await w.everyone(), await promised(w))) behind += 1;
        for (let pass = 0; pass < 3; pass += 1) {
          await w.look();
          await w.index();
        }
        expect([at, await w.everyone()]).toEqual([at, await promised(w)]);
        expect([at, await w.look()]).toEqual([at, false]);
      }
      expect(at).toBeLessThan(60);
      // The save did stop between the page and its copies.
      expect(behind).toBeGreaterThan(0);
    },
    60_000,
  );
});

describe("while a change to fewer people is unfinished", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER },
  ];
  /** The private copy is written, and the public one could not be taken away. */
  const halfMoved = async (cards = CARDS) => {
    const w = await world(cards);
    w.open.setDown(true);
    expect(await setCard(w, "only-me")).toMatchObject({
      status: 200,
      body: { unfinished: "moving" },
    });
    w.open.setDown(false);
    expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(true);
    return w;
  };

  /** Rewrites the text of the copy `store` holds of the card, as another app with the member's grant does. */
  const rewrite = (store: Store, text: string) =>
    store.put(`${CARD_COLLECTION}/${SECRET}`, {
      $type: CARD_COLLECTION,
      content: { $type: "sh.unset.md.defs#document", text },
    });

  test.each([
    ["public", "open"],
    ["private", "closed"],
  ] as const)(
    "the worker removes neither copy once the %s one was changed, and the member picks either",
    async (_which, side) => {
      for (const pick of ["cards", "versions"] as const) {
        const w = await halfMoved();
        rewrite(w[side], "changed elsewhere");
        await settle(w);
        expect(await unfinished(w)).toEqual(["conflict"]);
        expect(await w.everyone()).toEqual(onlyOther);
        expect((await texts(w)).toSorted()).toEqual(["changed elsewhere", OTHER, SECRET]);
        const chosen = (await w.own())[pick].find((card) => card.rkey === SECRET) as Shown;
        const kept = await w.ask(`/me/page/cards/${SECRET}/visibility`, "PUT", {
          cid: chosen.cid,
          visibility: "only-me",
          keep: true,
        });
        expect(kept.status).toBe(200);
        await settle(w);
        expect((await texts(w)).toSorted()).toEqual([OTHER, textOf(chosen)].toSorted());
        expect(await unfinished(w)).toEqual([]);
        expect(await w.everyone()).toEqual(onlyOther);
      }
    },
  );

  test.each(["found before", "found by it"])(
    "a page closed over a card in two versions, %s, says that the member has to choose, and is not tried again",
    async (when) => {
      const w = await halfMoved();
      rewrite(w.open, "changed elsewhere");
      if (when === "found before") await settle(w);
      else await sql(`DELETE FROM app.page_narrowing WHERE did = '${w.owner}'`);
      const { status, body } = await setPage(w, "friends");
      expect({ status, body }).toMatchObject({ status: 200, body: { visibility: "friends", undecided: 1 } });
      expect(body).not.toHaveProperty("unfinished");
      expect(body).not.toHaveProperty("unmoved");
      expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(true);
      expect(await w.finish()).toBe("done");
      expect((await w.ask("/me/page")).body).toMatchObject({ undecided: 1 });
      const kept = (await secretOf(w))?.cid;
      expect((await setCard(w, "only-me", true, kept)).status).toBe(200);
      await settle(w);
      expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(false);
      expect((await setPage(w, "only-me")).body).not.toHaveProperty("undecided");
      expect((await w.ask("/me/page")).body).not.toHaveProperty("undecided");
    },
  );

  test("an audience's space, which any app may read, gives up the card before the change is answered", async () => {
    const w = await world([
      { rkey: SECRET, text: SECRET, level: "followers" },
      { rkey: OTHER, text: OTHER },
    ]);
    const held = () => [...w.spaces.followers.records.keys()].filter((path) => path.startsWith(CARD_COLLECTION));
    expect(held()).toHaveLength(1);
    w.closed.setDown(true);
    expect(await setCard(w, "only-me")).toMatchObject({ status: 200, body: { unfinished: "moving" } });
    expect(held()).toEqual([]);
    // Nor does the worker give it back while the page in the personal space still names followers.
    await w.finish();
    expect(held()).toEqual([]);
  });

  test("the member's preview shows what others see", async () => {
    const w = await halfMoved();
    for (const audience of ["public", "followers", "friends"]) expect(await w.preview(audience)).toEqual([OTHER]);
  });

  test("the member sees the card once, at the level they chose", async () => {
    const { cards, versions } = await (await halfMoved()).own();
    expect(cards.filter((card) => card.rkey === SECRET)).toMatchObject([
      { visibility: "only-me", unfinished: "moving" },
    ]);
    expect(versions).toEqual([]);
  });

  test("deleting the card deletes both copies", async () => {
    const w = await halfMoved();
    const card = await secretOf(w);
    await w.ask("/me/page/documents", "PATCH", {
      documents: [{ rkey: SECRET, cid: card?.cid, delete: true }],
    });
    await settle(w);
    expect(await texts(w)).toEqual([OTHER]);
    expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(false);
    expect(await w.everyone()).toEqual(onlyOther);
  });

  test("deleting the card leaves a public copy another app changed meanwhile, for the member to decide about", async () => {
    const w = await halfMoved();
    const card = await secretOf(w);
    rewrite(w.open, "changed elsewhere");
    const deleted = await w.ask("/me/page/documents", "PATCH", {
      documents: [{ rkey: SECRET, cid: card?.cid, delete: true }],
    });
    expect(deleted.body.deleted).toHaveLength(1);
    for (const caughtUp of [false, true]) {
      if (caughtUp) await settle(w);
      expect((await texts(w)).toSorted()).toEqual([OTHER, "changed elsewhere"].toSorted());
      expect(await unfinished(w)).toEqual(["conflict"]);
      expect(await w.everyone()).toEqual(onlyOther);
    }
    // They may let everyone see it after all, or delete that one too.
    const left = await secretOf(w);
    await w.ask("/me/page/documents", "PATCH", { documents: [{ rkey: SECRET, cid: left?.cid, delete: true }] });
    await settle(w);
    expect(await texts(w)).toEqual([OTHER]);
    expect(await w.everyone()).toEqual(onlyOther);
  });

  test("the member may open it to everyone again, and that ends it", async () => {
    const w = await halfMoved();
    expect((await setCard(w, null)).status).toBe(200);
    await settle(w);
    expect(await w.everyone()).toEqual({
      visitor: [OTHER, SECRET],
      stranger: [OTHER, SECRET],
      follower: [OTHER, SECRET],
      friend: [OTHER, SECRET],
    });
    expect(await unfinished(w)).toEqual([]);
    expect(await texts(w)).toHaveLength(2);
  });

  test("opening it again that fails part way leaves it closed and asks the member", async () => {
    const w = await halfMoved();
    w.closed.setDown(true);
    await setCard(w, null);
    w.closed.setDown(false);
    await settle(w);
    expect(await w.everyone()).toEqual(onlyOther);
    expect(await unfinished(w)).toEqual(["conflict"]);
    expect((await setCard(w, null)).status).toBe(200);
    expect((await w.everyone()).visitor).toEqual([OTHER, SECRET]);
  });

  test("a public copy another app writes back stays hidden, and the member is asked", async () => {
    const w = await world(CARDS);
    const [page, card] = [`${PAGE_COLLECTION}/self`, `${CARD_COLLECTION}/${SECRET}`];
    const old = w.open.events();
    await setCard(w, "only-me");
    // The index has not caught up yet when the other app writes.
    w.open.put(card, old.get(card)?.value ?? {});
    w.open.put(page, old.get(page)?.value ?? {});
    await settle(w);
    expect(await w.everyone()).toEqual(onlyOther);
    expect(await unfinished(w)).toEqual(["conflict"]);
  });

  test("a page another app opens again stays closed, and its cards stay private", async () => {
    const w = await world(CARDS);
    await setPage(w, "only-me");
    const page = `${PAGE_COLLECTION}/self`;
    w.open.put(page, { ...w.open.records.get(page), visibility: "public" });
    await settle(w);
    expect(await w.everyone()).toEqual({
      visitor: [],
      stranger: [],
      follower: [],
      friend: [],
    });
    expect(await unfinished(w)).toEqual(["conflict"]);
    expect([...w.open.records.keys()].filter((path) => path.startsWith(CARD_COLLECTION))).toEqual([]);
  });

  test("an index sent back to any earlier version afterwards still shows nobody the card", async () => {
    const w = await world(CARDS);
    const first = w.open.events();
    rewrite(w.open, "public too, for a while");
    const second = w.open.events();
    await setCard(w, "only-me");
    await settle(w);
    for (const old of [first, second]) {
      await w.index(old);
      expect(await w.everyone()).toEqual(onlyOther);
    }
  });

  test("so does one sent back after a second ask, made when nothing public was left", async () => {
    for (const settled of [false, true]) {
      const w = await world(CARDS);
      const old = w.open.events();
      await setCard(w, "friends");
      if (settled) await settle(w);
      await setCard(w, "only-me");
      await settle(w);
      await w.index(old);
      expect(await w.everyone()).toEqual(onlyOther);
    }
  });

  test("a page sent back to when it was public stays closed", async () => {
    const w = await world([{ rkey: OTHER, text: OTHER }]);
    const first = w.open.events();
    const page = `${PAGE_COLLECTION}/self`;
    w.open.put(page, { ...w.open.records.get(page), createdAt: "2026-12-03T12:00:00.000Z" });
    const second = w.open.events();
    await setPage(w, "only-me");
    await settle(w);
    for (const old of [first, second]) {
      await w.index(old);
      expect((await w.everyone()).visitor).toEqual([]);
    }
  });

  test("an old version coming back meanwhile does not keep the change open, and a new one later is shown", async () => {
    const w = await world(CARDS);
    const old = w.open.events();
    await setCard(w, "only-me");
    for (let pass = 0; pass < 4; pass += 1) {
      await w.index(old);
      await w.finish();
    }
    expect(await w.everyone()).toEqual(onlyOther);
    // Another app publishes it once the change is over: the member's own doing.
    for (const path of [`${CARD_COLLECTION}/${SECRET}`, `${PAGE_COLLECTION}/self`])
      w.open.put(path, old.get(path)?.value ?? {});
    await w.index();
    expect((await w.everyone()).visitor).toEqual([OTHER, SECRET]);
  });

  test.each([
    { at: 2, picture: false },
    { at: 3, picture: false },
    // A card with a picture moves by itself.
    { at: 2, picture: true },
    { at: 3, picture: true },
    { at: 4, picture: true },
  ])(
    "a page whose turn ends at write $at is closed all the same, and its member is told it goes on (pictures: $picture)",
    async ({ at, picture }) => {
      const w = await world(
        [SECRET, OTHER, "third", "fourth"].map((text) => ({ rkey: text, text, ...(picture ? { picture } : {}) })),
      );
      const stop = w.gate.stopAt("before a write", at);
      const closing = setPage(w, "only-me");
      await stop.reached;
      await w.cutLock();
      stop.resume();
      const answer = await closing;
      expect(answer).toMatchObject({ status: 200, body: { visibility: "only-me", unfinished: "moving" } });
      expect(answer.body.unmoved).toBeGreaterThan(0);
      expect(await w.everyone()).toEqual({ visitor: [], stranger: [], follower: [], friend: [] });
      await settle(w);
      expect(await unfinished(w)).toEqual([]);
      expect([...w.open.records.keys()].filter((path) => path.startsWith(CARD_COLLECTION))).toEqual([]);
      expect((await texts(w)).toSorted()).toEqual(["fourth", OTHER, SECRET, "third"]);
    },
    20_000,
  );

  test("a page's cards leave the repo in one commit, once the member's space holds every one", async () => {
    const names = [SECRET, OTHER, "third", "fourth", "fifth"];
    const w = await world(names.map((text) => ({ rkey: text, text })));
    const cardsIn = (store: Store) =>
      [...store.records.keys()].filter((path) => path.startsWith(`${CARD_COLLECTION}/`)).length;
    // The page's own level is the first write to the repo.
    const stop = w.gate.stopAt("a write to the repo", 2);
    const closing = setPage(w, "only-me");
    await stop.reached;
    expect([cardsIn(w.open), cardsIn(w.closed)]).toEqual([5, 5]);
    const next = w.gate.stopAt("a write to the repo", 1);
    stop.resume();
    expect(await Promise.race([closing.then(() => "answered"), next.reached.then(() => "another commit")])).toBe(
      "answered",
    );
    expect([cardsIn(w.open), cardsIn(w.closed)]).toEqual([0, 5]);
    expect((await closing).body.unfinished).toBeUndefined();
    expect((await texts(w)).toSorted()).toEqual(names.toSorted());
  });

  test("what another app writes to the page while it is being closed is kept, and the page still closes", async () => {
    const w = await world(CARDS);
    const stop = w.gate.stopAt("a write to our own stores", 1);
    const closing = setPage(w, "only-me");
    await stop.reached;
    const page = w.open.records.get(`${PAGE_COLLECTION}/self`) ?? {};
    w.open.put(`${PAGE_COLLECTION}/self`, { ...page, title: "Written elsewhere" });
    stop.resume();
    expect((await closing).status).toBe(200);
    expect((await w.everyone()).visitor).toEqual([]);
    await settle(w);
    expect(w.open.records.get(`${PAGE_COLLECTION}/self`)).toMatchObject({
      title: "Written elsewhere",
      visibility: "only-me",
    });
    expect((await w.everyone()).visitor).toEqual([]);
  });

  test("choosing the level another app already gave the page closes it before the index hears of that", async () => {
    const w = await world(CARDS);
    const page = w.open.records.get(`${PAGE_COLLECTION}/self`) ?? {};
    w.open.put(`${PAGE_COLLECTION}/self`, { ...page, visibility: "only-me" });
    expect((await w.everyone()).visitor).toEqual([OTHER, SECRET]);
    expect(await w.restricted("visitor")).toBe(false);
    expect((await setPage(w, "only-me")).status).toBe(200);
    expect(await w.restricted("visitor")).toBe(true);
    expect((await w.everyone()).visitor).toEqual([]);
  });

  test("the same old event delivered twice shows nobody the card", async () => {
    const w = await world(CARDS);
    const old = w.open.events();
    await setCard(w, "only-me");
    await settle(w);
    for (let time = 0; time < 2; time += 1) {
      await w.deliver(old);
      expect(await w.everyone()).toEqual(onlyOther);
    }
  });

  test("a full resync neither brings a closed card back nor hides one that is public again", async () => {
    for (const missed of [true, false]) {
      const w = await world(CARDS);
      const old = w.open.events();
      await setCard(w, "only-me");
      await settle(w);
      // The index may never have been told that the card went.
      await w.index(missed ? old : w.open.events());
      await w.deliver(w.open.events(), "resynced");
      expect(await w.everyone()).toEqual(onlyOther);
      // Public again by another app, and then by the member here.
      for (const path of [`${CARD_COLLECTION}/${SECRET}`, `${PAGE_COLLECTION}/self`])
        w.open.put(path, old.get(path)?.value ?? {});
      await w.deliver(w.open.events(), "resynced");
      expect((await w.everyone()).visitor).toEqual([OTHER, SECRET]);
      expect((await setCard(w, "only-me")).status).toBe(200);
      await settle(w);
      await w.deliver(w.open.events(), "resynced");
      expect(await w.everyone()).toEqual(onlyOther);
      expect((await setCard(w, null)).status).toBe(200);
      await w.deliver(w.open.events(), "resynced");
      expect((await w.everyone()).visitor).toEqual([OTHER, SECRET]);
    }
  });

  test("everyone else is refused, and the member is not, when Postgres cannot say what is unfinished", async () => {
    const w = await halfMoved();
    await sql("REVOKE SELECT ON app.page_narrowing FROM backend");
    try {
      await expect(w.seen("visitor")).rejects.toThrow("503");
      await expect(w.seen("friend")).rejects.toThrow("503");
      expect((await w.ask(`/users/${w.owner}/profile`)).status).toBe(200);
    } finally {
      await sql("GRANT SELECT ON app.page_narrowing TO backend");
    }
  });
});

describe("choices of who sees the page that overlap", () => {
  const PRIVATE: readonly Card[] = [
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER },
  ];
  /** Its leases last as long as the API's, so a busy machine ends none of them. */
  const slowMachine = async (cards = PRIVATE) => {
    const w = await world(cards);
    w.levelTimes.leaseMs = 15_000;
    return w;
  };
  const nobody: Views = { visitor: [], stranger: [], follower: [], friend: [] };
  const all = [OTHER, SECRET];
  const everybody: Views = { visitor: all, stranger: all, follower: all, friend: all };
  const inRepo = (w: World) => [...w.open.records.keys()].filter((path) => path.startsWith(CARD_COLLECTION));
  /** Resolves, once called, when another choice is on record than now. */
  const nextChoice = async (w: World) => {
    const version = async () =>
      (
        (await pool`SELECT version FROM app.page_narrowing WHERE did = ${w.owner} AND card = ''`) as {
          version: string;
        }[]
      )[0]?.version;
    const before = await version();
    return async () => {
      while ((await version()) === before) await Bun.sleep(20);
    };
  };
  /** A page the member closed, with nothing left to do. */
  const closedPage = async () => {
    const w = await slowMachine();
    await setPage(w, "only-me");
    await settle(w);
    expect(await unfinished(w)).toEqual([]);
    return w;
  };

  /** Every write an opening asks for its turn before, one after the other, until one goes by untouched. */
  const eachStep = async (check: (w: World, opening: ReturnType<typeof setPage>, go: () => void) => Promise<void>) => {
    let at = 1;
    for (; at < 30; at += 1) {
      const w = await closedPage();
      const stop = w.gate.stopAt("before a write", at);
      const opening = setPage(w, "public");
      if ((await Promise.race([stop.reached.then(() => "stopped"), opening.then(() => "over")])) === "over") break;
      await check(w, opening, stop.resume);
    }
    expect(at).toBeGreaterThan(3);
    expect(at).toBeLessThan(30);
  };

  test("closing during an opening holds at once, with no lease to be had, and the opening stops", async () => {
    await eachStep(async (w, opening, go) => {
      await w.index();
      const free = await w.noLeases();
      const asked = await nextChoice(w);
      const closing = setPage(w, "only-me");
      await asked();
      // Nothing of the closing has a turn yet, and nobody is shown the page any more.
      expect(await w.everyone()).toEqual(nobody);
      free();
      const before = inRepo(w).length;
      go();
      const opened = await opening;
      expect([opened.status, opened.body.visibility]).toEqual([409, undefined]);
      expect(inRepo(w).length).toBeLessThanOrEqual(before);
      const closed = await closing;
      expect([closed.status, closed.body.visibility]).toEqual([200, "only-me"]);
      await w.index();
      expect(await w.everyone()).toEqual(nobody);
      await settle(w);
      expect(await w.everyone()).toEqual(nobody);
      expect([inRepo(w), await unfinished(w), (await texts(w)).toSorted()]).toEqual([[], [], all]);
    });
  }, 120_000);

  const NEW = "3jzfcijpj2z2k";
  const documents = (w: World, ...drafts: readonly object[]) =>
    w.ask("/me/page/documents", "PATCH", { documents: drafts });
  const newCard = (text: string) => ({ rkey: "", cid: "", key: NEW, text, audience: "public" });
  const openPage = async (cards: readonly Card[] = PRIVATE) => {
    const w = await slowMachine(cards);
    await w.index();
    return w;
  };
  const ONE_CLOSED: readonly Card[] = [
    { rkey: SECRET, text: SECRET, level: "only-me" },
    { rkey: OTHER, text: OTHER },
  ];
  const publicText = (w: World) => JSON.stringify([...w.open.records.values()]);

  test.each([
    ["a new card", PRIVATE, (w: World) => documents(w, newCard("just written")), "just written", all],
    [
      "new words on a card",
      PRIVATE,
      async (w: World) =>
        documents(w, { rkey: SECRET, cid: (await secretOf(w))?.cid, text: "just written", audience: "public" }),
      "just written",
      all,
    ],
    ["a private card being opened", ONE_CLOSED, (w: World) => setCard(w, "public"), `"text":"${SECRET}"`, all],
  ] as const)(
    "closing the page stops %s before it reaches the public repo",
    async (_what, cards, change, words, left) => {
      let at = 1;
      let stopped = 0;
      for (; at < 30; at += 1) {
        const w = await openPage(cards);
        const stop = w.gate.stopAt("before a write", at);
        const changing = change(w);
        if ((await Promise.race([stop.reached.then(() => "stopped"), changing.then(() => "over")])) === "over") break;
        const already = publicText(w).includes(words);
        const asked = await nextChoice(w);
        const began = performance.now();
        const closing = setPage(w, "only-me");
        await asked();
        expect(await w.everyone()).toEqual(nobody);
        stop.resume();
        const { status, body } = await changing;
        if (!already) {
          stopped += 1;
          expect(publicText(w)).not.toContain(words);
          // Nothing the member is told is saved is missing.
          expect([status, body.saved ?? []]).toEqual([body.saved === undefined ? 503 : 200, []]);
        }
        expect(await closing).toMatchObject({ status: 200, body: { visibility: "only-me" } });
        // It had its turn as soon as the change under way came to its next write.
        expect(performance.now() - began).toBeLessThan(5_000);
        await settle(w);
        expect([await w.everyone(), inRepo(w), await unfinished(w)]).toEqual([nobody, [], []]);
        if (!already) expect((await texts(w)).toSorted()).toEqual([...left]);
      }
      expect(stopped).toBeGreaterThan(0);
      expect(at).toBeLessThan(30);
    },
    120_000,
  );

  test.each([
    ["a card being closed", (w: World) => setCard(w, "only-me")],
    [
      "a card being deleted",
      async (w: World) => documents(w, { rkey: SECRET, cid: (await secretOf(w))?.cid, delete: true }),
    ],
  ])("closing the page while %s has yet to write anything asks the member to try again", async (_what, change) => {
    const w = await openPage();
    const asked = await nextChoice(w);
    let closing: ReturnType<typeof setPage> | undefined;
    w.atTurn(async () => {
      closing = setPage(w, "only-me");
      await asked();
    });
    expect(await change(w)).toMatchObject({ status: 503, body: { code: "busy" } });
    expect(await closing).toMatchObject({ status: 200, body: { visibility: "only-me" } });
    await settle(w);
    expect([await w.everyone(), inRepo(w), await unfinished(w)]).toEqual([nobody, [], []]);
    expect((await texts(w)).toSorted()).toEqual([...all]);
  });

  test("a save whose server is slow does not keep the page open, and a save after the closing goes to the space", async () => {
    const w = await openPage();
    const stop = w.gate.stopAt("before a write", 1);
    const saving = documents(w, newCard("just written"));
    await stop.reached;
    const closed = await setPage(w, "only-me");
    expect([closed.status, closed.body]).toEqual([200, { visibility: "only-me", unfinished: "moving" }]);
    expect(await w.everyone()).toEqual(nobody);
    stop.resume();
    expect((await saving).body).toMatchObject({ saved: [], unsaved: [{ rkey: "", index: 0 }] });
    const again = await documents(w, { ...newCard("just written"), audience: "only-me" });
    expect(again.body).toMatchObject({ unsaved: [], saved: [{ rkey: NEW }] });
    expect(publicText(w)).not.toContain("just written");
    await settle(w);
    expect([await w.everyone(), inRepo(w), await unfinished(w)]).toEqual([nobody, [], []]);
    expect((await texts(w)).toSorted()).toEqual(["just written", OTHER, SECRET].toSorted());
  }, 30_000);

  test("closing that never gets its turn is answered with the level in force, and the job writes it", async () => {
    const w = await slowMachine();
    const free = await w.noLeases();
    const { status, body } = await setPage(w, "only-me");
    expect([status, body]).toEqual([200, { visibility: "only-me", unfinished: "moving" }]);
    expect(await w.everyone()).toEqual(nobody);
    free();
    await settle(w);
    expect([await w.everyone(), inRepo(w), await unfinished(w)]).toEqual([nobody, [], []]);
  }, 30_000);

  test("an opening that never gets its turn changes nothing, and says busy", async () => {
    const w = await closedPage();
    const free = await w.noLeases();
    expect((await setPage(w, "public")).status).toBe(503);
    free();
    await settle(w);
    expect([await w.everyone(), await unfinished(w)]).toEqual([nobody, []]);
  }, 30_000);

  test("a card closed during a long page change is refused with nothing begun, or hidden before the answer", async () => {
    const ofCard = async (w: World) =>
      ((await pool`SELECT 1 FROM app.page_narrowing WHERE did = ${w.owner} AND card = ${SECRET}`) as unknown[]).length;
    for (const ends of [false, true]) {
      const w = await slowMachine();
      await setPage(w, "public");
      await settle(w);
      const stop = w.gate.stopAt("before a write", 1);
      const paging = setPage(w, "signed-in");
      await stop.reached;
      const during = await w.everyone();
      expect(during).toEqual({ ...everybody, visitor: [] });
      const began = performance.now();
      const closing = setCard(w, "only-me");
      await w.lockWanted();
      if (ends) stop.resume();
      const { status, body } = await closing;
      // Well before web gives the request up.
      expect(performance.now() - began).toBeLessThan(15_000);
      if (ends) {
        expect(status).toBe(200);
        const hidden: Views = { visitor: [], stranger: [OTHER], follower: [OTHER], friend: [OTHER] };
        expect(await w.everyone()).toEqual(hidden);
        await paging;
        await settle(w);
        expect(await w.everyone()).toEqual(hidden);
      } else {
        expect([status, body.code, await ofCard(w)]).toEqual([503, "busy", 0]);
        expect(await w.everyone()).toEqual(during);
        stop.resume();
        await paging;
      }
    }
  }, 60_000);

  test("an opening that still waits for its turn does not win over a closing asked after it", async () => {
    const w = await closedPage();
    const stop = w.gate.stopAt("before a write", 1);
    const first = setPage(w, "public");
    await stop.reached;
    const second = setPage(w, "public");
    await w.lockWanted();
    const asked = await nextChoice(w);
    const closing = setPage(w, "only-me");
    await asked();
    stop.resume();
    expect([(await first).status, (await second).status, (await closing).status]).toEqual([409, 409, 200]);
    await settle(w);
    expect([await w.everyone(), inRepo(w)]).toEqual([nobody, []]);
  });

  test("an opening whose process dies at any write leaves the page as it was, and nothing unfinished", async () => {
    let at = 1;
    let opened = 0;
    for (; at < 40; at += 1) {
      const w = await closedPage();
      w.gate.plan(at, "is the process's last");
      await setPage(w, "public").catch(() => undefined);
      w.gate.clear();
      if (!w.gate.hit()) break;
      const now = await w.everyone().catch((error: unknown) => {
        throw new Error(`write ${at}: ${String(error)}`);
      });
      await w.cutLock();
      await w.look();
      await settle(w);
      const after = await w.everyone();
      // Once it was open for certain the job brings the rest of the cards; until then it is closed, now and later.
      if (now.visitor.length === 0 && after.visitor.length === 0) expect(after).toEqual(nobody);
      else {
        opened += 1;
        expect(after).toEqual(everybody);
      }
      expect([at, await unfinished(w), (await texts(w)).toSorted()]).toEqual([at, [], all]);
      expect((await setPage(w, "public")).body.visibility).toBe("public");
      await settle(w);
      expect(await w.everyone()).toEqual(everybody);
    }
    expect(at).toBeGreaterThan(5);
    expect(opened).toBeGreaterThan(0);
  }, 120_000);

  test("opening the page after a closing opens it, whether that closing had finished or not", async () => {
    for (const passes of [0, 1]) {
      const w = await slowMachine();
      await setPage(w, "only-me");
      if (passes > 0) await settle(w);
      const { status, body } = await setPage(w, "public");
      expect([status, body]).toEqual([200, { visibility: "public" }]);
      await settle(w);
      expect([await w.everyone(), await unfinished(w)]).toEqual([everybody, []]);
    }
  });

  test("a closing that runs out of time is answered as unfinished while its last write is still out", async () => {
    const w = await slowMachine();
    Object.assign(w.levelTimes, { turnMs: 200, waitMs: 400 });
    const stop = w.gate.stopAt("a write to the repo", 1);
    const asked = performance.now();
    const { status, body } = await setPage(w, "only-me");
    expect(performance.now() - asked).toBeLessThan(5_000);
    expect([status, body]).toEqual([200, { visibility: "only-me", unfinished: "moving" }]);
    expect(await w.everyone()).toEqual(nobody);
    stop.resume();
    await settle(w);
    expect([await w.everyone(), inRepo(w), await unfinished(w)]).toEqual([nobody, [], []]);
  });

  test("an opening whose time is over at any step is answered with what the page is then", async () => {
    const answers = new Set<number>();
    await eachStep(async (w, opening, go) => {
      w.levelTimes.turnMs = 0;
      go();
      const { status, body } = await opening;
      answers.add(status);
      await w.index();
      const open = status === 200;
      expect([status, body.visibility]).toEqual(open ? [200, "public"] : [503, undefined]);
      if (!open) expect(await w.everyone()).toEqual(nobody);
      await settle(w);
      expect([await w.everyone(), await unfinished(w)]).toEqual([open ? everybody : nobody, []]);
    });
    expect([...answers].toSorted()).toEqual([200, 503]);
  }, 120_000);

  test("an opening that runs out of time is not saved, also when its last write still lands", async () => {
    const w = await closedPage();
    Object.assign(w.levelTimes, { turnMs: 200, waitMs: 400 });
    const stop = w.gate.stopAt("a write to the repo", 1);
    expect((await setPage(w, "public")).status).toBe(503);
    expect((await w.own()).page.visibility).toBe("only-me");
    stop.resume();
    await settle(w);
    expect([await w.everyone(), await unfinished(w)]).toEqual([nobody, []]);
    expect(w.open.records.get(`${PAGE_COLLECTION}/self`)).toMatchObject({ visibility: "only-me" });
  });
});

describe("while the member's PDS answers nobody", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET, picture: true },
    { rkey: OTHER, text: OTHER },
  ];
  const NOBODY: Views = { visitor: [], stranger: [], follower: [], friend: [] };
  const PAGE = `${PAGE_COLLECTION}/self`;
  /**
   * Asks while the PDS is away; what everyone else is shown is looked at before it is back. Someone an audience's space
   * may admit is answered 503 then, which shows them nothing.
   */
  const askAway = async (w: World, ask: () => ReturnType<World["ask"]>) => {
    w.gate.setAway(true);
    const answer = await ask();
    const shown = { ...NOBODY };
    for (const viewer of Object.keys(VIEWERS) as Viewer[])
      shown[viewer] = await w.seen(viewer).catch((error: Error) => {
        expect(`${viewer}: ${error.message}`).toContain("answered 503");
        return [];
      });
    w.gate.setAway(false);
    return { answer, shown };
  };
  /** Who sees the card named SECRET when it is `level` on a public page. */
  const withLevel = async (level: string) => {
    const w = await world([
      { rkey: SECRET, text: SECRET, level },
      { rkey: OTHER, text: OTHER },
    ]);
    return { w, cid: (await secretOf(w))?.cid as string };
  };

  test.each(["followers", "friends", "chosen", "only-me"])(
    "a public page closed to %s is closed to everyone else at once, and the worker writes it later",
    async (level) => {
      const w = await world(CARDS);
      const { answer, shown } = await askAway(w, () => setPage(w, level));
      expect(answer).toMatchObject({ status: 200, body: { visibility: level, unfinished: "moving" } });
      expect(shown.visitor).toEqual([]);
      expect(shown.stranger).toEqual([]);
      // The PDS is back, and nobody has asked again.
      const early = await w.everyone();
      expect(early.visitor).toEqual([]);
      expect(early.stranger).toEqual([]);
      expect(await w.pictures("visitor")).toBe(false);
      await settle(w);
      expect(w.open.records.get(PAGE)?.visibility).toBe(level);
      expect(await unfinished(w)).toEqual([]);
      const later = await w.everyone();
      expect(later.visitor).toEqual([]);
      expect(later.stranger).toEqual([]);
      if (level === "followers") expect(later.follower).toEqual([OTHER, SECRET]);
      expect((await texts(w)).toSorted()).toEqual([OTHER, SECRET]);
    },
  );

  test("a page opened to more people stays as it was, now and later, and says it is not saved", async () => {
    for (const wider of ["followers", "public"]) {
      const w = await world(CARDS);
      await setPage(w, "only-me");
      await settle(w);
      const recorded = await w.recorded();
      const { answer, shown } = await askAway(w, () => setPage(w, wider));
      expect([wider, answer.status]).toEqual([wider, 503]);
      expect(shown).toEqual(NOBODY);
      expect(await w.recorded()).toEqual(recorded);
      await settle(w);
      expect((await w.own()).page).toEqual({ visibility: "only-me", chosen: true } as never);
      expect(await w.everyone()).toEqual(NOBODY);
      // Nothing is left in the way of the next choice.
      expect((await setPage(w, wider)).body).toEqual({ visibility: wider });
      await settle(w);
      expect((await w.everyone()).follower).toEqual([OTHER, SECRET]);
      expect(await unfinished(w)).toEqual([]);
    }
  });

  test("a stricter change still unfinished is not loosened", async () => {
    const w = await world(CARDS);
    await askAway(w, () => setPage(w, "only-me"));
    const { answer } = await askAway(w, () => setPage(w, "followers"));
    expect(answer.status).toBe(503);
    expect(await w.recorded()).toEqual([["", "only-me", "moving"]]);
    await settle(w);
    expect(w.open.records.get(PAGE)?.visibility).toBe("only-me");
    const stricter = await world(CARDS);
    await askAway(stricter, () => setPage(stricter, "followers"));
    expect((await askAway(stricter, () => setPage(stricter, "chosen"))).answer.status).toBe(200);
    expect(await stricter.recorded()).toEqual([["", "chosen", "moving"]]);
  });

  test.each([
    ["public", "followers", "followers"],
    ["followers", "chosen", "chosen"],
    ["only-me", "followers", "only-me"],
  ])(
    "a page nobody can tell the level of, really %s, asked to be %s: not saved, never wider, and %s once it can be read",
    async (real, asked, later) => {
      const w = await world(CARDS);
      if (real !== "public") {
        await setPage(w, real);
        await settle(w);
      }
      // Nothing here knows the page: not the index, nor a change made before.
      await sql(`DELETE FROM app.page_narrowing WHERE did = '${w.owner}';
        DELETE FROM appview.record WHERE did = '${w.owner}'`);
      w.gate.setAway(true);
      expect((await setPage(w, asked)).status).toBe(503);
      // Its public records can be read nowhere, so nobody is answered at all.
      expect((await w.askAs("visitor", `/users/${w.owner}/profile`)).body.cards).toBeUndefined();
      w.gate.setAway(false);
      await w.index();
      expect((await w.everyone()).visitor).toEqual([]);
      await settle(w);
      expect((await w.own()).page).toEqual({ visibility: later, chosen: true } as never);
      expect((await setPage(w, "public")).body).toEqual({ visibility: "public" });
      await settle(w);
      expect((await w.everyone()).visitor).toEqual([OTHER, SECRET]);
    },
  );

  test.each(["only-me", "friends"])(
    "a public card kept to %s leaves everyone else's page at once, with its picture, and the worker moves it later",
    async (level) => {
      const w = await world(CARDS);
      const cid = (await secretOf(w))?.cid as string;
      const { answer, shown } = await askAway(w, () => setCard(w, level, undefined, cid));
      expect(answer).toMatchObject({ status: 200, body: { cid, visibility: level, unfinished: "moving" } });
      expect(shown).toEqual(onlyOther);
      expect(beyond(await w.everyone(), onlyOther)).toEqual([]);
      expect(await w.pictures("visitor")).toBe(false);
      expect(await secretOf(w)).toMatchObject({ visibility: level, unfinished: "moving" });
      await settle(w);
      expect(await w.everyone()).toEqual(level === "friends" ? toFriends : onlyOther);
      expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(false);
      expect(await unfinished(w)).toEqual([]);
      expect((await texts(w)).toSorted()).toEqual([OTHER, SECRET]);
    },
  );

  test("a card taken from followers is theirs no more as soon as the PDS is back", async () => {
    const { w, cid } = await withLevel("followers");
    expect((await w.everyone()).follower).toEqual([OTHER, SECRET]);
    const { answer } = await askAway(w, () => setCard(w, "only-me", undefined, cid));
    expect(answer).toMatchObject({ status: 200, body: { unfinished: "moving" } });
    expect(await w.everyone()).toEqual(onlyOther);
    await settle(w);
    expect(await w.everyone()).toEqual(onlyOther);
    expect(await secretOf(w)).toMatchObject({ visibility: "only-me" });
  });

  test("a card opened to more people stays as it was, now and later, and says it is not saved", async () => {
    for (const wider of ["followers", null]) {
      const { w, cid } = await withLevel("only-me");
      expect((await askAway(w, () => setCard(w, wider, undefined, cid))).answer.status).toBe(503);
      expect((await secretOf(w))?.visibility).toBe("only-me");
      await settle(w);
      expect(await w.everyone()).toEqual(onlyOther);
      expect((await secretOf(w))?.visibility).toBe("only-me");
      expect(await unfinished(w)).toEqual([]);
      expect((await setCard(w, wider)).status).toBe(200);
      await settle(w);
      expect((await w.everyone()).follower).toEqual([OTHER, SECRET]);
    }
  });

  test("a card whose level nobody can tell is held to the one asked for, and says it is not saved", async () => {
    const { w, cid } = await withLevel("followers");
    expect((await askAway(w, () => setCard(w, "friends", undefined, cid))).answer.status).toBe(503);
    expect((await w.everyone()).follower).toEqual([OTHER]);
    await settle(w);
    expect(await w.everyone()).toEqual(toFriends);
    expect(await unfinished(w)).toEqual([]);
  });

  test("a card whose two versions differ still asks which one to keep", async () => {
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER },
    ]);
    w.open.setDown(true);
    await setCard(w, "friends");
    w.open.setDown(false);
    w.open.put(`${CARD_COLLECTION}/${SECRET}`, {
      $type: CARD_COLLECTION,
      content: { $type: "sh.unset.md.defs#document", text: "changed elsewhere" },
    });
    await settle(w);
    const other = (await w.own()).versions[0] as Shown;
    expect((await askAway(w, () => setCard(w, "only-me", true, other.cid))).answer.status).toBe(503);
    expect(await w.everyone()).toEqual(onlyOther);
    await settle(w);
    expect(await unfinished(w)).toEqual(["conflict"]);
    expect((await texts(w)).toSorted()).toEqual(["changed elsewhere", OTHER, SECRET]);
    expect(await w.everyone()).toEqual(onlyOther);
  });
});

describe("a card deleted, or closed, while the member's PDS is away or slow", () => {
  const PUBLIC: readonly Card[] = [
    { rkey: SECRET, text: SECRET, picture: true },
    { rkey: OTHER, text: OTHER },
  ];
  const FRIENDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET, level: "friends" },
    { rkey: OTHER, text: OTHER },
  ];
  const remove = async (w: World, cid?: string) =>
    w.ask("/me/page/documents", "PATCH", {
      documents: [{ rkey: SECRET, cid: cid ?? (await secretOf(w))?.cid, delete: true }],
    });
  const whileAway = async (w: World, ask: () => ReturnType<World["ask"]>) => {
    w.gate.setAway(true);
    const answer = await ask();
    const visitor = await w.seen("visitor");
    w.gate.setAway(false);
    return { answer, visitor };
  };
  const BOTH = [OTHER, SECRET];
  /** The answer to a deletion the PDS did not hear of. */
  const notYet = {
    saved: [],
    deleted: [],
    conflicts: [],
    refused: [],
    unsaved: [{ rkey: SECRET, index: 0 }],
    undeleted: [{ rkey: SECRET, index: 0, again: true }],
    stopped: "pds_unreachable",
  };
  const held = async (w: World) => (await w.recorded()).filter(([, , state]) => state !== "finished");

  test.each([
    ["everyone", PUBLIC],
    ["friends", FRIENDS],
  ])("a card for %s is gone for them at once, and is deleted once the PDS is back", async (_who, cards) => {
    const w = await world(cards);
    const cid = (await secretOf(w))?.cid;
    const { answer, visitor } = await whileAway(w, () => remove(w, cid));
    expect(answer.body).toEqual(notYet);
    expect(visitor).toEqual([OTHER]);
    // The worker's tries while the PDS is still away change nothing.
    w.gate.setAway(true);
    await settle(w);
    w.gate.setAway(false);
    expect(await w.everyone()).toEqual(onlyOther);
    expect(await w.pictures("visitor")).toBe(false);
    // The member still has the card, at the level it had, and is told that its deletion is tried again.
    const { cards: own } = await w.own();
    expect(own.find((card) => card.rkey === SECRET)).toMatchObject({ unfinished: "moving", deleting: true });
    expect(own.find((card) => card.rkey === SECRET)?.visibility).toBe(cards[0]?.level);
    await settle(w);
    expect(await texts(w)).toEqual([OTHER]);
    expect(await w.everyone()).toEqual(onlyOther);
    expect(await held(w)).toEqual([]);
    // The editor, still open, tries its save again: the card is deleted, not changed by someone else.
    expect((await remove(w, cid)).body).toMatchObject({ deleted: [{ rkey: SECRET, index: 0 }], conflicts: [] });
    expect(await held(w)).toEqual([]);
  });

  test.each([
    ["everyone", PUBLIC, "public"],
    ["friends", FRIENDS, "friends"],
  ] as const)(
    "a card for %s whose deletion is refused stays hidden until the member deletes it again or shows it again",
    async (_who, cards, level) => {
      for (const answer of ["again", "show"]) {
        const w = await world(cards);
        const before = await w.everyone();
        const store = level === "public" ? w.open : w.closed;
        store.refuseDeletes(true);
        const refused = await remove(w);
        expect(refused.body).toMatchObject({ deleted: [], undeleted: [{ rkey: SECRET, index: 0, again: false }] });
        expect(refused.body.stopped).toBeUndefined();
        await settle(w);
        store.refuseDeletes(false);
        await settle(w);
        expect(await w.everyone()).toEqual(onlyOther);
        const card = (await w.own()).cards.find((each) => each.rkey === SECRET);
        expect(card).toMatchObject({ unfinished: "conflict", deleting: true });
        if (answer === "again") expect((await remove(w, card?.cid)).body.deleted).toHaveLength(1);
        else {
          // What the notice's button sends.
          const chosen = { cid: card?.cid, visibility: level, keep: true };
          expect((await w.ask(`/me/page/cards/${SECRET}/visibility`, "PUT", chosen)).status).toBe(200);
        }
        await settle(w);
        expect(await w.everyone()).toEqual(answer === "again" ? onlyOther : before);
        expect((await texts(w)).includes(SECRET)).toBe(answer === "show");
        expect(await held(w)).toEqual([]);
      }
    },
  );

  test("a card changed by another app before its deletion is tried again is kept, and asked about", async () => {
    const w = await world(PUBLIC);
    const cid = (await secretOf(w))?.cid;
    await whileAway(w, () => remove(w, cid));
    const path = `${CARD_COLLECTION}/${SECRET}`;
    w.open.put(path, { ...w.open.records.get(path), createdAt: "2026-12-22T13:00:00.000Z" });
    await settle(w);
    expect(await w.everyone()).toEqual(onlyOther);
    expect((await texts(w)).toSorted()).toEqual(BOTH.toSorted());
    expect(await unfinished(w)).toEqual(["conflict"]);
    expect((await remove(w)).body.deleted).toHaveLength(1);
    await settle(w);
    expect(await texts(w)).toEqual([OTHER]);
  });

  test("a card on its way to friends that is then deleted reaches no friend", async () => {
    const w = await world(PUBLIC);
    const cid = (await secretOf(w))?.cid;
    await whileAway(w, () => w.ask(`/me/page/cards/${SECRET}/visibility`, "PUT", { cid, visibility: "friends" }));
    expect((await whileAway(w, () => remove(w, cid))).answer.body).toEqual(notYet);
    await settle(w);
    expect(await texts(w)).toEqual([OTHER]);
    expect(await w.everyone()).toEqual(onlyOther);
  });

  test("a card kept after all is shown again to whom the member chooses", async () => {
    const w = await world(PUBLIC);
    const cid = (await secretOf(w))?.cid;
    await whileAway(w, () => remove(w, cid));
    expect((await setCard(w, "public")).status).toBe(200);
    await settle(w);
    expect(await w.everyone()).toEqual({ visitor: BOTH, stranger: BOTH, follower: BOTH, friend: BOTH });
    expect(await unfinished(w)).toEqual([]);
  });

  test("words saved with a deletion that did not finish are not saved, and are saved with the next try", async () => {
    const w = await world(PUBLIC);
    const { cards } = await w.own();
    const cidOf = (rkey: string) => cards.find((card) => card.rkey === rkey)?.cid;
    const save = () =>
      w.ask("/me/page/documents", "PATCH", {
        documents: [
          { rkey: SECRET, cid: cidOf(SECRET), delete: true },
          { rkey: OTHER, cid: cidOf(OTHER), audience: "public", text: "new words" },
        ],
      });
    const { answer } = await whileAway(w, save);
    expect(answer.body).toMatchObject({ saved: [], deleted: [], unsaved: [{ index: 0 }, { index: 1 }] });
    expect(answer.body).toMatchObject({ undeleted: [{ rkey: SECRET, again: true }], stopped: "pds_unreachable" });
    const again = await save();
    expect(again.body).toMatchObject({ saved: [{ rkey: OTHER }], deleted: [{ rkey: SECRET }], conflicts: [] });
    await settle(w);
    expect(await w.seen("visitor")).toEqual(["new words"]);
  });

  const CHANGES: readonly {
    readonly what: string;
    readonly left: string[];
    readonly ask: (w: World, cid: string) => ReturnType<World["ask"]>;
  }[] = [
    { what: "a deleted card", left: [OTHER], ask: (w, cid) => remove(w, cid) },
    {
      what: "a card made less open",
      left: [OTHER],
      ask: (w, cid) => w.ask(`/me/page/cards/${SECRET}/visibility`, "PUT", { cid, visibility: "only-me" }),
    },
    { what: "a page made less open", left: [], ask: (w) => setPage(w, "only-me") },
  ];

  test.each(CHANGES)("$what is gone before a slow PDS has answered anything", async ({ left, ask }) => {
    const w = await world(PUBLIC);
    const cid = (await secretOf(w))?.cid as string;
    const answer = w.gate.slow();
    const asked = ask(w, cid);
    let shown: unknown;
    for (let tries = 0; tries < 50; tries += 1) {
      shown = await w.seen("visitor");
      if (Bun.deepEquals(shown, left)) break;
      await Bun.sleep(20);
    }
    answer();
    expect((await asked).status).toBe(200);
    expect(shown).toEqual(left);
    await settle(w);
    expect(await w.seen("visitor")).toEqual(left);
    expect(await held(w)).toEqual([]);
  });

  test.each(CHANGES.flatMap((change) => [false, true].map((looked) => ({ ...change, looked }))))(
    "$what ends as the PDS has it when a write given up on arrives later (after the worker looked: $looked)",
    async ({ left, ask, looked }) => {
      let at = 1;
      for (; at < 60; at += 1) {
        const w = await world(PUBLIC);
        const cid = (await secretOf(w))?.cid as string;
        w.gate.plan(at, "arrives after it was given up on");
        const answer = await ask(w, cid).catch(() => undefined);
        w.gate.clear();
        if (!w.gate.hit()) break;
        // Our own database refused the record: nothing was promised, and nothing was sent.
        if (answer === undefined || answer.status === 500) continue;
        expect([at, await w.seen("visitor")]).toEqual([at, left]);
        if (looked) await settle(w);
        expect([at, await w.seen("visitor")]).toEqual([at, left]);
        await w.gate.arrive();
        await w.index();
        await settle(w);
        expect([at, await w.seen("visitor")]).toEqual([at, left]);
        // What the member is shown is what the PDS holds.
        const stored = [...w.open.records.keys(), ...w.closed.records.keys()].includes(`${CARD_COLLECTION}/${SECRET}`);
        expect([at, (await texts(w)).includes(SECRET)]).toEqual([at, stored]);
        const [again] = [await ask(w, (await secretOf(w))?.cid ?? cid)];
        expect([at, again.status < 500]).toEqual([at, true]);
        await settle(w);
        expect([at, await w.seen("visitor"), await unfinished(w)]).toEqual([at, left, []]);
      }
      expect(at).toBeGreaterThan(2);
      expect(at).toBeLessThan(60);
    },
    60_000,
  );
});

describe("a page opened to more people, but not to everyone", () => {
  const CLOSER = "closer";
  const none: Views = { visitor: [], stranger: [], follower: [], friend: [] };
  const all = [CLOSER, OTHER, SECRET];
  const FOLLOWERS: Views = { ...none, follower: [OTHER, SECRET], friend: all };
  const LEVELS: Readonly<Record<string, Views>> = {
    followers: FOLLOWERS,
    "signed-in": { ...FOLLOWERS, stranger: [OTHER, SECRET] },
  };
  const everyone = async (w: World) =>
    Object.fromEntries(
      Object.entries(await w.everyone()).map(([viewer, seen]) => [viewer, seen.toSorted()]),
    ) as unknown as Views;
  /** A page closed to friends with two cards that go with it, and one the member keeps for friends whatever the page is. */
  const closed = async (level: string, settled: boolean) => {
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER },
      { rkey: CLOSER, text: CLOSER, level: "friends" },
    ]);
    await setPage(w, level);
    if (settled) await settle(w);
    return w;
  };
  const CASES = Object.keys(LEVELS).flatMap((to) =>
    ["friends", "only-me"].flatMap((from) => [false, true].map((settled) => ({ from, to, settled }))),
  );

  test.each(CASES)(
    "from $from to $to takes its cards along, and closing it again takes them back at once (over by then: $settled)",
    async ({ from, to, settled }) => {
      const w = await closed(from, settled);
      expect((await setPage(w, to)).body).toEqual({ visibility: to });
      // Readers go by the page record the index has; the worker has nothing to do with it.
      await w.index();
      expect(await everyone(w)).toEqual(LEVELS[to] as Views);
      await settle(w);
      expect([await everyone(w), await unfinished(w)]).toEqual([LEVELS[to] as Views, []]);
      expect((await setPage(w, "friends")).status).toBe(200);
      expect(await everyone(w)).toEqual({ ...none, friend: all });
      await settle(w);
      expect([await everyone(w), await unfinished(w)]).toEqual([{ ...none, friend: all }, []]);
    },
  );

  const byAnotherApp = (w: World) => {
    const page = w.closed.records.get(`${PAGE_COLLECTION}/self`);
    const cards = (page?.cards as { uri: string }[]).map((each) =>
      each.uri.endsWith(`/${SECRET}`) ? { ...each, visibility: "friends" } : each,
    );
    w.closed.put(`${PAGE_COLLECTION}/self`, { ...page, cards });
  };

  test.each([null, "public"])("takes along a card the member had set to %s, as open as the page", async (own) => {
    const w = await closed("friends", true);
    await setCard(w, own);
    await setPage(w, "followers");
    await w.index();
    expect(await everyone(w)).toEqual(FOLLOWERS);
  });

  test.each([undefined, null, "public"])(
    "leaves a card with friends that another app gave to them, after the member had set it to %s",
    async (own) => {
      const w = await closed("friends", false);
      if (own !== undefined) await setCard(w, own);
      byAnotherApp(w);
      await setPage(w, "followers");
      for (let pass = 0; pass < 2; pass += 1) {
        await w.index();
        expect(await everyone(w)).toEqual({ ...none, follower: [OTHER], friend: all });
        await settle(w);
      }
    },
  );

  test.each(FAULTS)(
    "shows nobody more than that when a write %s, and the worker finishes it",
    async (fault) => {
      let at = 1;
      for (; at < 80; at += 1) {
        const w = await closed("friends", false);
        w.gate.plan(at, fault);
        const answer = await setPage(w, "followers").catch(() => undefined);
        w.gate.clear();
        if (!w.gate.hit()) break;
        expect([at, beyond(await everyone(w), FOLLOWERS)]).toEqual([at, []]);
        await w.cutLock();
        await w.look();
        await settle(w);
        const after = await everyone(w);
        expect([at, beyond(after, FOLLOWERS)]).toEqual([at, []]);
        if (answer?.status === 200) expect([at, after]).toEqual([at, FOLLOWERS]);
        expect((await setPage(w, "followers")).body.visibility).toBe("followers");
        await settle(w);
        expect([at, await everyone(w), await unfinished(w)]).toEqual([at, FOLLOWERS, []]);
      }
      expect(at).toBeGreaterThan(5);
      expect(at).toBeLessThan(80);
    },
    120_000,
  );
});

describe("a page opened while one of its cards is still being changed", () => {
  const BOTH = [OTHER, SECRET];
  /** A page for followers, and a card on it that the member just made as open as the page, whatever that is. */
  const changed = async (level: string | null, seen: "written" | "not written") => {
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER },
    ]);
    await setPage(w, "followers");
    await settle(w);
    w.open.setDown(seen === "not written");
    await setCard(w, level);
    w.open.setDown(false);
    const left = (await w.recorded()).filter(([card, , state]) => card === SECRET && state !== "finished");
    expect(left).toEqual([[SECRET, "followers", seen === "written" ? "settling" : "moving"]]);
    return w;
  };
  const CASES = [null, "public"].flatMap((level) =>
    (["written", "not written"] as const).map((seen) => ({ level, seen })),
  );

  test.each(CASES)(
    "shows the card to everyone, when its own level is $level and $seen yet",
    async ({ level, seen }) => {
      for (let at = 0; at < 60; at += 1) {
        const w = await changed(level, seen);
        if (at > 0) w.gate.plan(at, "is refused");
        const answer = await setPage(w, "public").catch(() => undefined);
        w.gate.clear();
        if (at > 0 && !w.gate.hit()) {
          expect(at).toBeGreaterThan(1);
          return;
        }
        // As the worker goes on: for as long as a pass says that something is left.
        for (let pass = 0; pass < 6 && (await w.finish()) !== "done"; pass += 1) await w.index();
        await w.index();
        // Either everyone sees the card, or the member was not told that all is done, and is asked.
        const visitor = await w.seen("visitor");
        const marked = (await w.own()).cards.find((card) => card.rkey === SECRET)?.unfinished;
        if (answer?.status !== 200) continue;
        if (at === 0 || answer.body.unmoved === undefined) expect([at, visitor]).toEqual([at, BOTH]);
        else expect([at, marked]).toEqual([at, visitor.includes(SECRET) ? undefined : "conflict"]);
      }
      throw new Error("the page never opened undisturbed");
    },
    60_000,
  );

  test.each(CASES.flatMap((each) => FAULTS.map((fault) => ({ ...each, fault }))))(
    "goes on opening the card without the member, own level $level, $seen yet, when a write of it $fault",
    async ({ level, seen, fault }) => {
      let stopped = 0;
      for (let at = 1; at < 60; at += 1) {
        const w = await changed(level, seen);
        w.gate.plan(at, fault);
        const answer = await setPage(w, "public").catch(() => undefined);
        const hit = w.gate.hit();
        w.gate.clear();
        if (!hit) {
          expect(stopped).toBeGreaterThan(0);
          return;
        }
        for (let pass = 0; pass < 6 && (await w.finish()) !== "done"; pass += 1) await w.index();
        await w.index();
        // The page itself did not open: that is asked elsewhere.
        if (answer?.status !== 200 || answer.body.unmoved === undefined) continue;
        stopped += 1;
        expect([at, (await w.own()).cards.find((card) => card.rkey === SECRET)?.unfinished]).toEqual([at, undefined]);
        expect([at, await w.seen("visitor")]).toEqual([at, BOTH]);
      }
      throw new Error("the page never opened undisturbed");
    },
    120_000,
  );

  test.each(CASES)(
    "keeps the card in when the page is closed again meanwhile, its own level $level and $seen yet",
    async ({ level, seen }) => {
      for (let at = 0; at < 60; at += 1) {
        const w = await changed(level, seen);
        if (at > 0) w.gate.plan(at, "is refused");
        await setPage(w, "public").catch(() => undefined);
        w.gate.clear();
        if (at > 0 && !w.gate.hit()) return;
        expect((await setPage(w, "only-me")).status).toBe(200);
        expect([at, await w.everyone()]).toEqual([at, { visitor: [], stranger: [], follower: [], friend: [] }]);
        await settle(w);
        // It is back in the public repo only when opening it stopped part way, which the member is then asked about.
        const marked = (await w.own()).cards.find((card) => card.rkey === SECRET)?.unfinished;
        if (w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)) expect([at, marked]).toEqual([at, "conflict"]);
        expect([at, await w.everyone()]).toEqual([at, { visitor: [], stranger: [], follower: [], friend: [] }]);
      }
      throw new Error("the page never opened undisturbed");
    },
    60_000,
  );

  test.each(CASES)(
    "keeps the card to fewer people when another app chose that before the worker goes on, its own level $level and $seen yet",
    async ({ level, seen }) => {
      for (let at = 0; at < 60; at += 1) {
        const w = await changed(level, seen);
        if (at > 0) w.gate.plan(at, "is refused");
        await setPage(w, "public").catch(() => undefined);
        w.gate.clear();
        if (at > 0 && !w.gate.hit()) {
          expect(at).toBeGreaterThan(1);
          return;
        }
        for (const store of [w.open, w.closed]) {
          const page = store.records.get(`${PAGE_COLLECTION}/self`);
          const cards = ((page?.cards ?? []) as { uri: string }[]).map((entry) =>
            entry.uri.endsWith(`/${SECRET}`) ? { ...entry, visibility: "friends" } : entry,
          );
          if (page !== undefined) store.put(`${PAGE_COLLECTION}/self`, { ...page, cards });
        }
        await w.index();
        expect([at, await w.seen("visitor")]).not.toEqual([at, expect.arrayContaining([SECRET])]);
        for (let pass = 0; pass < 6; pass += 1) {
          await w.finish();
          await w.index();
          expect([at, pass, await w.seen("visitor")]).not.toEqual([at, pass, expect.arrayContaining([SECRET])]);
        }
      }
      throw new Error("the page never opened undisturbed");
    },
    60_000,
  );
});

test("the page job opens no card whose member's account stops being active while its pictures are copied", async () => {
  const w = await world([
    { rkey: SECRET, text: SECRET, picture: true },
    { rkey: OTHER, text: OTHER },
  ]);
  await setPage(w, "followers");
  await settle(w);
  w.open.setDown(true);
  await setCard(w, null);
  w.open.setDown(false);
  const path = `${PAGE_COLLECTION}/self`;
  w.open.put(path, { ...w.open.records.get(path), visibility: "public" });
  // Tap saw another app write it, after the page was closed here.
  await w.index();
  w.during("the picture's file", async () => w.setActive(false));
  await w.finish();
  expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(false);
  expect(w.closed.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(true);
  w.setActive(true);
  await settle(w);
  expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(true);
});

describe("a change to more people whose copies for an audience are late", () => {
  const FRIENDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET, level: "friends" },
    { rkey: OTHER, text: OTHER },
  ];
  const ALL: Views = { ...onlyOther, friend: [OTHER, SECRET] };
  test.each<{ what: string; cards: readonly Card[]; before?: string; ask: (w: World) => ReturnType<World["ask"]> }>([
    { what: "a page for followers, now public", cards: FRIENDS, before: "followers", ask: (w) => setPage(w, "public") },
    { what: "a page for its owner, now public", cards: FRIENDS, before: "only-me", ask: (w) => setPage(w, "public") },
    {
      what: "a card for its owner, now for friends",
      cards: [{ ...FRIENDS[0], level: "only-me" } as Card, FRIENDS[1] as Card],
      ask: (w) => setCard(w, "friends"),
    },
  ])(
    "$what: the answer says it is saved, and the worker brings the copies",
    async ({ cards, before, ask }) => {
      let late = 0;
      let at = 1;
      for (; at < 60; at += 1) {
        const w = await world(cards);
        if (before !== undefined) {
          await setPage(w, before);
          await settle(w);
        }
        const was = await w.everyone();
        w.gate.plan(at, "is refused");
        const answer = await ask(w).catch(() => undefined);
        w.gate.clear();
        if (!w.gate.hit()) break;
        await w.index();
        // A card the PDS did not take yet is counted in the answer (`unmoved`), and its own notice asks the member.
        if (answer?.status === 200 && answer.body.unmoved === undefined) {
          if (answer.body.late === true) {
            late += 1;
            expect([at, await w.look()]).toEqual([at, true]);
          }
          await settle(w);
          expect([at, await w.everyone()]).toEqual([at, ALL]);
          expect(await unfinished(w)).toEqual([]);
          // Nothing keeps the worker coming back.
          expect((await w.recorded()).filter(([, , state]) => state !== "finished")).toEqual([]);
        } else if (answer?.status === 503) {
          // Told it is not saved: so it is, whatever runs next. A 500, when our own database fails, says neither.
          expect([at, beyond(await w.everyone(), was)]).toEqual([at, []]);
          await settle(w);
          expect([at, beyond(await w.everyone(), was)]).toEqual([at, []]);
        }
      }
      expect(late).toBeGreaterThan(0);
      expect(at).toBeLessThan(60);
    },
    60_000,
  );

  test("a row an earlier release left for them is found and ended", async () => {
    const w = await world(FRIENDS);
    await createPageNarrowings(pool).begin(w.owner, {
      card: LATE_COPIES,
      level: "public",
      ownLevel: null,
      withPage: false,
      sourceCid: null,
    });
    expect(await w.look()).toBe(true);
    expect(await w.everyone()).toEqual(ALL);
    expect((await w.recorded()).map(([row]) => row)).not.toContain(LATE_COPIES);
  });
});

describe("a new card on a page that is not public", () => {
  const CARDS: readonly Card[] = [{ rkey: OTHER, text: OTHER }];
  const write = (w: World) =>
    w.ask("/me/page/documents", "PATCH", {
      documents: [
        {
          rkey: "",
          cid: "",
          key: "3jzfcijpj2z2k",
          audience: "public",
          text: "my secret note",
          layout: { x: 0, y: 4, w: 2, h: 2 },
        },
      ],
    });
  const inRepo = (w: World) => JSON.stringify([...w.open.records]).includes("my secret note");

  test("is not saved when the page's level cannot be read, and the member is told", async () => {
    const w = await world(CARDS);
    await setPage(w, "only-me");
    await settle(w);
    w.open.missPages(1);
    const { body } = await write(w);
    expect(inRepo(w)).toBe(false);
    expect(body).toMatchObject({ saved: [], unsaved: [{ rkey: "", index: 0 }], stopped: "pds_unreachable" });
    expect((await write(w)).body.saved).toHaveLength(1);
    expect(inRepo(w)).toBe(false);
    expect(await texts(w)).toContain("my secret note");
    expect((await w.everyone()).visitor).toEqual([]);
  });

  test("goes to the member's space while the page is still being closed", async () => {
    const w = await world(CARDS);
    w.open.setDown(true);
    expect((await setPage(w, "only-me")).body.unfinished).toBe("moving");
    w.open.setDown(false);
    expect((await write(w)).body.saved).toHaveLength(1);
    expect(inRepo(w)).toBe(false);
    await settle(w);
    expect(inRepo(w)).toBe(false);
    expect(await texts(w)).toContain("my secret note");
  });
});

describe("new words for a card that is still in the public repo", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER },
  ];
  const edit = (w: World, cid: string | undefined) =>
    w.ask("/me/page/documents", "PATCH", {
      documents: [{ rkey: SECRET, cid, audience: "public", text: "my secret note" }],
    });
  const inRepo = (w: World) => JSON.stringify([...w.open.records]).includes("my secret note");

  test.each([
    { name: "the card", close: (w: World) => setCard(w, "only-me") },
    { name: "the page", close: (w: World) => setPage(w, "only-me") },
  ])("go to the member's space once $name is only for them, or are not saved", async ({ close }) => {
    const w = await world(CARDS);
    w.closed.setDown(true);
    await close(w);
    const cid = (await secretOf(w))?.cid;
    const refused = await edit(w, cid);
    expect(inRepo(w)).toBe(false);
    expect(refused.body.saved ?? []).toEqual([]);
    w.closed.setDown(false);
    expect((await edit(w, cid)).body.saved).toHaveLength(1);
    expect(inRepo(w)).toBe(false);
    await settle(w);
    expect(inRepo(w)).toBe(false);
    expect(await texts(w)).toContain("my secret note");
    expect((await w.everyone()).visitor).not.toContain("my secret note");
  });

  test("wait for the member's choice when another app moved the card into the open", async () => {
    const w = await world(CARDS);
    const [page, card] = [`${PAGE_COLLECTION}/self`, `${CARD_COLLECTION}/${SECRET}`];
    const old = w.open.events();
    await setCard(w, "only-me");
    for (const path of [card, page]) w.open.put(path, old.get(path)?.value ?? {});
    w.closed.put(page, { ...w.closed.records.get(page), cards: [] });
    await settle(w);
    expect(await unfinished(w)).toEqual(["conflict"]);
    const cid = (await secretOf(w))?.cid;
    expect((await edit(w, cid)).body).toMatchObject({ saved: [], conflicts: [{ rkey: SECRET, index: 0 }] });
    expect(inRepo(w)).toBe(false);
    expect((await setCard(w, "only-me")).status).toBe(200);
    expect((await edit(w, (await secretOf(w))?.cid)).body.saved).toHaveLength(1);
    expect(inRepo(w)).toBe(false);
  });
});

describe("what a save sends to the public repo", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER },
  ];
  const page = `${PAGE_COLLECTION}/self`;
  const WORDS = { audience: "public", text: "my secret note" };
  const NEW = { ...WORDS, rkey: "", cid: "", key: "3jzfcijpj2z2k" };
  const save = (w: World, draft: object) => w.ask("/me/page/documents", "PATCH", { documents: [draft] });
  const inRepo = (w: World) => JSON.stringify([...w.open.records]).includes("my secret note");
  /** Another app gives the page, or the card on it, to the member only. */
  const closePage = (w: World) => w.open.put(page, { ...w.open.records.get(page), visibility: "only-me" });
  const closeCard = (w: World) => {
    const record = w.open.records.get(page) as { cards: { uri: string }[] };
    const cards = record.cards.map((entry) =>
      entry.uri.endsWith(SECRET) ? { ...entry, visibility: "only-me" } : entry,
    );
    w.open.put(page, { ...record, cards });
  };

  test.each([
    { name: "a new card, when the page", close: closePage, draft: async () => NEW },
    {
      name: "new words, when the page",
      close: closePage,
      draft: async (w: World) => ({ ...WORDS, rkey: SECRET, cid: (await secretOf(w))?.cid }),
    },
    {
      name: "new words, when the card",
      close: closeCard,
      draft: async (w: World) => ({ ...WORDS, rkey: SECRET, cid: (await secretOf(w))?.cid }),
    },
  ])("is not $name is closed by another app while it saves", async ({ close, draft }) => {
    const w = await world(CARDS);
    const sent = await draft(w);
    w.open.afterNextPage(() => close(w));
    const { body } = await save(w, sent);
    expect(inRepo(w)).toBe(false);
    expect(body).toMatchObject({ saved: [], conflicts: [{ index: 0 }] });
  });

  test("is only what is public, when one save holds cards of both kinds", async () => {
    const w = await world(CARDS);
    closeCard(w);
    const [secret, other] = [await secretOf(w), (await w.own()).cards.find((card) => card.rkey === OTHER)];
    const documents = [
      { ...WORDS, rkey: SECRET, cid: secret?.cid },
      { rkey: OTHER, cid: other?.cid, audience: "public", text: "for everyone" },
    ];
    const { body } = await w.ask("/me/page/documents", "PATCH", { documents });
    expect((body.saved as { index: number }[]).map((each) => each.index).toSorted()).toEqual([0, 1]);
    expect(inRepo(w)).toBe(false);
    await settle(w);
    expect((await w.everyone()).visitor).toEqual(["for everyone"]);
    expect((await texts(w)).toSorted()).toEqual(["for everyone", "my secret note"]);
  });

  test("is nothing that is not public, when the sign-in cannot reach the member's space", async () => {
    for (const close of [closePage, closeCard]) {
      const w = await world(CARDS);
      const cid = (await secretOf(w))?.cid;
      close(w);
      w.closed.withoutPermission();
      const drafts = [{ ...WORDS, rkey: SECRET, cid }, ...(close === closePage ? [NEW] : [])];
      for (const draft of drafts) {
        const { body } = await save(w, draft);
        expect(body).toMatchObject({ saved: [], unsaved: [{ index: 0 }], stopped: "scope_missing" });
        expect(inRepo(w)).toBe(false);
      }
    }
  });
});

describe("words an editor showed as being for fewer people than would read them now", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER },
  ];
  const WORDS = "my secret note";
  const save = (w: World, draft: object) => w.ask("/me/page/documents", "PATCH", { documents: [draft] });
  const everywhere = (w: World) =>
    JSON.stringify([w.open, ...Object.values(w.spaces)].map((store) => [...store.records])).includes(WORDS);
  const newCard = async () => ({ rkey: "", cid: "", key: "3jzfcijpj2z2k", text: WORDS });
  const newContent = async () => ({
    rkey: "",
    cid: "",
    key: "3jzfcijpj2z2k",
    content: { kind: "skills", items: [WORDS] },
  });
  const edit = async (w: World) => ({ rkey: SECRET, cid: (await secretOf(w))?.cid, text: WORDS });
  /** The editor opened while the page, or the card, was for the member only; then it was opened up elsewhere. */
  const widened = {
    page: async (w: World, now = "public") => {
      expect((await setPage(w, now)).status).toBe(200);
    },
    card: async (w: World) => {
      expect((await setCard(w, null)).status).toBe(200);
    },
  };

  test.each([
    { name: "a new card, on a page public by now", of: "page", draft: newCard, now: "public" },
    { name: "a new card of another kind, on a page public by now", of: "page", draft: newContent, now: "public" },
    { name: "a new card, on a page for followers by now", of: "page", draft: newCard, now: "followers" },
    { name: "an edit of a card, on a page public by now", of: "page", draft: edit, now: "public" },
    { name: "an edit of a card, on a page for followers by now", of: "page", draft: edit, now: "followers" },
    { name: "an edit of a card public by now", of: "card", draft: edit, now: "public" },
  ] as const)("are not written, and are once sent for that: $name", async ({ of, draft, now }) => {
    const w = await world(CARDS);
    await (of === "page" ? setPage(w, "only-me") : setCard(w, "only-me"));
    await settle(w);
    const sent = await draft(w);
    await (of === "page" ? widened.page(w, now) : widened.card(w));
    await settle(w);
    const { body } = await save(w, { ...sent, audience: "only-me" });
    expect(body).toMatchObject({ saved: [], refused: [{ rkey: sent.rkey, index: 0, code: "audience_widened" }] });
    expect(everywhere(w)).toBe(false);
    expect(await texts(w)).not.toContain(WORDS);
    // The version is the one the editor holds: only the audience was in the way.
    expect((await save(w, { ...sent, audience: now })).body.saved).toHaveLength(1);
    expect(everywhere(w)).toBe(true);
  });

  test("a picture added for them is not sent to the member's server either, on a new card or one there", async () => {
    const w = await world([{ rkey: SECRET, text: SECRET, picture: true }]);
    await setPage(w, "only-me");
    await settle(w);
    const cid = (await secretOf(w))?.cid;
    await widened.page(w);
    await settle(w);
    // The fence of the space says nothing about what was sent: copies are made anew after a refused save too.
    const stored = () =>
      [...w.open.records.keys(), ...w.closed.records.keys()]
        .filter((path) => !path.startsWith("sh.unset.fence/"))
        .toSorted();
    const pictures = stored();
    const [inRepo, inSpace] = [w.open.uploads(), w.closed.uploads()];
    const content = { kind: "pictures", images: [{ draft: "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f", alt: WORDS }] };
    for (const card of [
      { rkey: "", cid: "", key: "3jzfcijpj2z2k" },
      { rkey: SECRET, cid },
    ]) {
      const { body } = await save(w, { ...card, content, audience: "only-me" });
      expect(body).toMatchObject({ saved: [], refused: [{ rkey: card.rkey, index: 0, code: "audience_widened" }] });
    }
    expect(stored()).toEqual(pictures);
    expect([w.open.uploads(), w.closed.uploads()]).toEqual([inRepo, inSpace]);
    // Sent for everyone, as the page is now, the same picture is uploaded and published.
    const known = { rkey: "", cid: "", key: "3jzfcijpj2z2k", content, audience: "public" };
    expect((await save(w, known)).body.saved).toHaveLength(1);
    expect([w.open.uploads(), w.closed.uploads()]).toEqual([inRepo + 1, inSpace]);
  });

  test("are not written when another app opens the card up between the save's look at it and its commit", async () => {
    const w = await world([
      { rkey: SECRET, text: SECRET, level: "only-me" },
      { rkey: OTHER, text: OTHER },
    ]);
    const page = `${PAGE_COLLECTION}/self`;
    const sent = { ...(await edit(w)), audience: "only-me" };
    w.closed.afterNextPage(() => {
      const record = w.closed.records.get(page) as { cards: { uri: string }[] };
      w.closed.put(page, { ...record, cards: record.cards.map((entry) => ({ ...entry, visibility: "followers" })) });
    });
    expect((await save(w, sent)).body).toMatchObject({ saved: [], conflicts: [{ rkey: SECRET, index: 0 }] });
    expect(everywhere(w)).toBe(false);
    expect(await w.seen("follower")).toEqual([OTHER, SECRET]);
    // Asked again, the save sees whom the card is for now.
    expect((await save(w, sent)).body).toMatchObject({ saved: [], refused: [{ code: "audience_widened" }] });
    expect(everywhere(w)).toBe(false);
  });

  test("are not written when the card is opened up while the same save moves another one into the space", async () => {
    const MINE = "mine";
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: MINE, text: MINE, level: "only-me" },
    ]);
    const page = `${PAGE_COLLECTION}/self`;
    const level = (store: Store, visibility: string) => {
      const record = store.records.get(page) as { cards: { uri: string }[] };
      store.put(page, { ...record, cards: record.cards.map((entry) => ({ ...entry, visibility })) });
    };
    const mine = (await w.own()).cards.find((card) => card.rkey === MINE);
    const moved = { rkey: SECRET, cid: (await secretOf(w))?.cid, audience: "only-me", text: "moved words" };
    level(w.open, "only-me");
    w.closed.afterNextPage(() => level(w.closed, "followers"));
    const documents = [moved, { rkey: MINE, cid: mine?.cid, audience: "only-me", text: WORDS }];
    const { body } = await w.ask("/me/page/documents", "PATCH", { documents });
    expect(body).toMatchObject({ saved: [{ rkey: SECRET, index: 0 }], conflicts: [{ rkey: MINE, index: 1 }] });
    expect(everywhere(w)).toBe(false);
  });

  test("are not written on a public page when the editor does not say who it showed them to", async () => {
    const w = await world(CARDS);
    for (const draft of [await newCard(), await newContent(), await edit(w)]) {
      const { body } = await save(w, draft);
      expect(body).toMatchObject({ saved: [], refused: [{ index: 0, code: "audience_widened" }] });
    }
    expect(everywhere(w)).toBe(false);
  });

  test("are written when it is fewer people still, or the card itself is kept for fewer", async () => {
    const w = await world(CARDS);
    await setCard(w, "only-me");
    await settle(w);
    expect((await save(w, { ...(await edit(w)), audience: "only-me" })).body.saved).toHaveLength(1);
    await setPage(w, "only-me");
    await settle(w);
    expect((await save(w, { ...(await newCard()), audience: "public" })).body.saved).toHaveLength(1);
    expect(everywhere(w)).toBe(false);
    expect((await texts(w)).filter((text) => text === WORDS)).toHaveLength(2);
  });
});

describe("a change is finished only once the public record is gone", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER },
  ];
  const [page, card] = [`${PAGE_COLLECTION}/self`, `${CARD_COLLECTION}/${SECRET}`];
  const BROKEN = { $type: CARD_COLLECTION, content: "not what the lexicon says" };
  const stateOf = async (w: World, key = SECRET) =>
    (
      (await pool`SELECT state FROM app.page_narrowing WHERE did = ${w.owner} AND card = ${key}`) as { state: string }[]
    )[0]?.state;
  /** Another app takes the card off the page and leaves its record. */
  const unlist = (w: World) => {
    const record = w.open.records.get(page) as { cards: { uri: string }[] };
    w.open.put(page, { ...record, cards: record.cards.filter((entry) => !entry.uri.endsWith(SECRET)) });
  };

  test("a page that closes takes a card along that breaks the lexicon", async () => {
    const w = await world(CARDS);
    w.open.put(card, BROKEN);
    await setPage(w, "only-me");
    await settle(w);
    expect(w.open.records.has(card)).toBe(false);
    expect(w.closed.records.get(card)).toEqual(BROKEN);
  });

  test("a page that closes takes a card along whose place on the page is broken", async () => {
    const w = await world(CARDS);
    const record = w.open.records.get(page) as { cards: { uri: string }[] };
    w.open.put(page, { ...record, cards: record.cards.map((entry) => ({ ...entry, layout: { x: "wide" } })) });
    await setPage(w, "only-me");
    await settle(w);
    expect(w.open.records.has(card)).toBe(false);
    expect((await texts(w)).toSorted()).toEqual([OTHER, SECRET]);
  });

  test("a card taken off the page while it is moving is still taken out of the repo", async () => {
    const w = await world(CARDS);
    w.open.setDown(true);
    expect((await setCard(w, "only-me")).body.unfinished).toBe("moving");
    w.open.setDown(false);
    unlist(w);
    await settle(w);
    expect(w.open.records.has(card)).toBe(false);
    expect(await stateOf(w)).toBe("finished");
    expect(await texts(w)).toContain(SECRET);
  });

  test.each([
    { name: "that the page does not list", value: { $type: CARD_COLLECTION, content: { $type: "x", text: "x" } } },
    { name: "that breaks the lexicon", value: BROKEN },
  ])("a public record $name keeps it open until the member chooses", async ({ value }) => {
    const w = await world(CARDS);
    await setCard(w, "only-me");
    w.open.put(card, value);
    await settle(w);
    expect(await stateOf(w)).toBe("conflict");
    expect(await w.everyone()).toEqual(onlyOther);
    expect((await setCard(w, "only-me", true)).status).toBe(200);
    await settle(w);
    expect(w.open.records.has(card)).toBe(false);
    expect(await stateOf(w)).toBe("finished");
    expect(await texts(w)).toContain(SECRET);
  });

  test("a record that cannot be read keeps it open", async () => {
    const w = await world(CARDS);
    await setCard(w, "only-me");
    w.open.missCard(SECRET);
    await settle(w);
    expect(await stateOf(w)).toBe("settling");
    w.open.missCard();
    await settle(w);
    expect(await stateOf(w)).toBe("finished");
  });
});

describe("a reader whose request is already on its way", () => {
  const cards: readonly Card[] = [
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER },
  ];
  const NEW = "written after closing";
  const moments = [
    { moment: "the private page", collection: PAGE_COLLECTION },
    { moment: "the private card", collection: CARD_COLLECTION },
  ];
  const closes = [
    { what: "the page", close: (w: World) => setPage(w, "only-me") },
    { what: "the card", close: (w: World) => setCard(w, "only-me") },
  ];

  test.each(moments.flatMap((at) => closes.map((each) => ({ ...at, ...each }))))(
    "is not given words written after $what was closed, when that happens before it reads $moment",
    async ({ collection, close }) => {
      for (const finished of [false, true]) {
        const w = await world(cards);
        expect((await setCard(w, "signed-in")).status).toBe(200);
        await settle(w);
        expect(await w.seen("stranger")).toContain(SECRET);
        w.closed.beforeNextRead(collection, async () => {
          expect((await close(w)).status).toBe(200);
          if (finished) await settle(w);
          const draft = { rkey: SECRET, cid: (await secretOf(w))?.cid, audience: "public", text: NEW };
          const { body } = await w.ask("/me/page/documents", "PATCH", { documents: [draft] });
          expect(body.saved).toHaveLength(1);
        });
        expect(await w.seen("stranger")).not.toContain(NEW);
        expect(await texts(w)).toContain(NEW);
      }
    },
  );
});

describe("a reader whose answer is not sent yet when the member makes a change", () => {
  const PLAIN: readonly Card[] = [
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER },
  ];
  const WITH_PRIVATE: readonly Card[] = [
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER, level: "signed-in" },
  ];
  const FOR_FOLLOWERS: readonly Card[] = [
    { rkey: SECRET, text: SECRET, level: "followers" },
    { rkey: OTHER, text: OTHER },
  ];
  const setOther = async (w: World) => {
    const { cid } = (await w.own()).cards.find((card) => card.rkey === OTHER) ?? {};
    return w.ask(`/me/page/cards/${OTHER}/visibility`, "PUT", { cid, visibility: "only-me" });
  };
  const forget = async (w: World) => {
    await eraseRows(pool, { did: w.owner });
    return { status: 200 };
  };
  const profileOf = (w: World, viewer: Viewer) => w.askAs(viewer, `/users/${w.owner}/profile`);
  /** `read`, with `change` made and answered in the middle of it. */
  const readDuring = async <T>(
    w: World,
    after: Moment,
    change: () => Promise<{ status: number }>,
    read: () => Promise<T>,
  ) => {
    const made: number[] = [];
    w.during(after, async () => made.push((await change()).status));
    const answer = await read();
    expect(made).toEqual([200]);
    return answer;
  };
  const textsOf = (body: Record<string, unknown>) => (body.cards as Shown[]).map(textOf).toSorted();

  test.each<{ who: string; viewer: Viewer; after: Moment; cards: readonly Card[]; before?: (w: World) => unknown }>([
    { who: "a visitor", viewer: "visitor", after: "a decision", cards: PLAIN },
    { who: "a member, with no private card to show", viewer: "stranger", after: "the private cards", cards: PLAIN },
    { who: "a member", viewer: "stranger", after: "the private cards", cards: WITH_PRIVATE },
    { who: "a follower", viewer: "follower", after: "an audience's cards", cards: FOR_FOLLOWERS },
    {
      who: "someone the member blocked",
      viewer: "stranger",
      after: "a decision",
      cards: PLAIN,
      before: (w) => w.block("stranger"),
    },
    {
      who: "a visitor of a page that names no level",
      viewer: "visitor",
      after: "a decision",
      cards: PLAIN,
      before: async (w) => {
        const { visibility: _none, ...page } = w.open.records.get(`${PAGE_COLLECTION}/self`) ?? {};
        w.open.put(`${PAGE_COLLECTION}/self`, page);
        await w.index();
      },
    },
  ])("gives $who nothing of a page that was closed after $after", async ({ viewer, after, cards, before }) => {
    const w = await world(cards);
    await before?.(w);
    const open = await profileOf(w, viewer);
    expect(textsOf(open.body)).toContain(SECRET);
    expect(open.body.search).toEqual({ indexable: true, title: "Found by this" });
    const { status, body } = await readDuring(
      w,
      after,
      () => setPage(w, "only-me"),
      () => profileOf(w, viewer),
    );
    expect({ status, cards: body.cards, restricted: body.restricted, search: body.search }).toEqual({
      status: 200,
      cards: [],
      restricted: true,
      search: { indexable: false },
    });
    // The name and the look are for everyone, whoever sees the page.
    expect(body).toEqual((await profileOf(w, viewer)).body);
  });

  test("gives a visitor the page without the card that was closed", async () => {
    const w = await world(PLAIN);
    const { body } = await readDuring(
      w,
      "the page",
      () => setCard(w, "only-me"),
      () => profileOf(w, "visitor"),
    );
    expect(textsOf(body)).toEqual([OTHER]);
    expect(body.restricted).toBeUndefined();
  });

  test.each<{ what: string; change: (w: World) => ReturnType<World["ask"]>; follower: object }>([
    {
      what: "their card is for friends",
      change: (w) => setCard(w, "friends"),
      follower: { cards: [], restricted: undefined },
    },
    {
      what: "the page is for friends",
      change: (w) => setPage(w, "friends"),
      follower: { cards: [], restricted: true },
    },
  ])("gives a follower of a page for followers nothing once $what", async ({ change, follower }) => {
    const w = await world([{ rkey: SECRET, text: SECRET, level: "followers" }]);
    expect((await setPage(w, "followers")).status).toBe(200);
    await settle(w);
    expect(await w.seen("follower")).toEqual([SECRET]);
    const { body } = await readDuring(
      w,
      "an audience's cards",
      () => change(w),
      () => profileOf(w, "follower"),
    );
    expect({ cards: body.cards, restricted: body.restricted } as object).toEqual(follower);
  });

  test("gives nothing of a page whose member deleted their account", async () => {
    const w = await world(PLAIN);
    const { status, body } = await readDuring(
      w,
      "a decision",
      () => forget(w),
      () => profileOf(w, "visitor"),
    );
    expect([status, body.cards]).toEqual([404, undefined]);
  });

  test("gives nothing of a page closed before the last look, when the account is deleted right after it", async () => {
    const w = await world(PLAIN);
    const deleted: number[] = [];
    const close = async () => {
      const closed = await setPage(w, "only-me");
      w.afterLook(async () => deleted.push((await forget(w)).status));
      return closed;
    };
    const { status, body } = await readDuring(w, "a decision", close, () => profileOf(w, "visitor"));
    expect(deleted).toEqual([200]);
    expect([status, body.cards]).toEqual([404, undefined]);
  });

  test("gives nothing for members to a reader whose account became inactive while it was read", async () => {
    const w = await world(WITH_PRIVATE);
    expect(await w.seen("stranger")).toEqual([OTHER, SECRET].toSorted());
    await signUp(sql, VIEWERS.stranger);
    const suspend = async () => {
      await sql(`INSERT INTO appview.account (did, handle, active, status, updated_at)
        VALUES ('${VIEWERS.stranger}', 'stranger.test', false, 'suspended', now())`);
      return { status: 200 };
    };
    try {
      const { status, body } = await readDuring(w, "a decision", suspend, () => profileOf(w, "stranger"));
      expect([status, textsOf(body)]).toEqual([200, [SECRET]]);
    } finally {
      await sql(`DELETE FROM appview.account WHERE did = '${VIEWERS.stranger}'`);
    }
  });

  test("is given when the page closes right after the last look, and not to the next request", async () => {
    const w = await world(PLAIN);
    w.afterLook(() => setPage(w, "only-me"));
    const { status, body } = await profileOf(w, "visitor");
    expect([status, (body.cards as unknown[]).length]).toEqual([200, PLAIN.length]);
    expect(await w.seen("visitor")).toEqual([]);
  });

  test.each(["page_narrowing", "account_leaving"])("gives nothing when app.%s cannot be asked again", async (table) => {
    const w = await world(PLAIN);
    try {
      w.during("a decision", () => sql(`REVOKE SELECT ON app.${table} FROM backend`));
      const { status, body } = await profileOf(w, "visitor");
      expect([status, body.cards]).toEqual([503, undefined]);
    } finally {
      await sql(`GRANT SELECT ON app.${table} TO backend`);
    }
  });

  test("asks the reader to try again when the page changes each time it is read", async () => {
    const w = await world(PLAIN);
    w.during("the page", async () => {
      await setCard(w, "only-me");
      w.during("the page", () => setOther(w));
    });
    const { status, body } = await profileOf(w, "visitor");
    expect([status, body.cards]).toEqual([503, undefined]);
    expect(await w.seen("visitor")).toEqual([]);
  });

  test.each<{ where: string; viewer: Viewer; level?: string }>([
    { where: "the repo", viewer: "visitor" },
    { where: "the member's space", viewer: "stranger", level: "signed-in" },
  ])("gives no picture from $where once its card is closed, and still gives another", async ({ viewer, level }) => {
    for (const [change, status] of [
      [(w: World) => setCard(w, "only-me"), 404],
      [(w: World) => setPage(w, "only-me"), 404],
      [setOther, 200],
    ] as const) {
      const w = await world([
        { rkey: SECRET, text: SECRET, picture: true, ...(level === undefined ? {} : { level }) },
        { rkey: OTHER, text: OTHER },
      ]);
      const [address] = await (level === undefined ? w.open : w.closed).pictures();
      const picture = () => w.askAs(viewer, `/users/${w.owner}/images/${address}`);
      expect((await picture()).status).toBe(200);
      const answer = await readDuring(w, "the picture's file", () => change(w), picture);
      expect(answer.status).toBe(status);
    }
  });
});

test("the member's own page never mentions the space's fence, and closing a page keeps working with it there", async () => {
  const w = await world([
    { rkey: SECRET, text: SECRET, level: "only-me" },
    { rkey: OTHER, text: OTHER },
  ]);
  expect((await setPage(w, "only-me")).status).toBe(200);
  await settle(w);
  expect([...w.closed.records.keys()].filter((path) => path.startsWith("sh.unset.fence/"))).toHaveLength(2);
  const { body } = await w.ask("/me/page/documents", "GET");
  expect(body.cards).toHaveLength(2);
  expect(JSON.stringify(body)).not.toContain("fence");
});

test("a member who signed in before the space had a fence closes a card to others, and moves it once signed in again", async () => {
  const w = await world([
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER },
  ]);
  w.closed.signedInBefore("sh.unset.fence");
  expect(await setCard(w, "only-me")).toMatchObject({ status: 403, body: { code: "scope_missing" } });
  await settle(w);
  expect(await w.seen("stranger")).toEqual([OTHER]);
  expect([...w.closed.records.keys()].filter((path) => path.startsWith(`${CARD_COLLECTION}/`))).toEqual([]);

  w.closed.signedInAgain();
  expect((await setCard(w, "only-me")).status).toBe(200);
  await settle(w);
  expect(await unfinished(w)).toEqual([]);
  expect(w.closed.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(true);
  expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(false);
  expect((await setCard(w, null)).status).toBe(200);
  await settle(w);
  await w.index();
  expect((await w.seen("stranger")).toSorted()).toEqual([SECRET, OTHER].toSorted());
});

describe("a reader who already has words the member wrote for themselves", () => {
  test.each([
    { what: "page", close: (w: World) => setPage(w, "only-me"), open: (w: World) => setPage(w, "public") },
    { what: "card", close: (w: World) => setCard(w, "only-me"), open: (w: World) => setCard(w, null) },
  ])("is not shown them once the $what is open again with other words", async ({ close, open }) => {
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER },
    ]);
    await setCard(w, "signed-in");
    await settle(w);
    const write = async (text: string) => {
      const documents = [{ rkey: SECRET, cid: (await secretOf(w))?.cid, audience: "public", text }];
      const { body } = await w.ask("/me/page/documents", "PATCH", { documents });
      expect(body.saved).toHaveLength(1);
    };
    w.closed.beforeNextRead(CARD_COLLECTION, async () => {
      expect((await close(w)).status).toBe(200);
      await write("for my eyes only");
    });
    w.closed.afterNextRead(CARD_COLLECTION, async () => {
      await write("harmless");
      expect((await open(w)).status).toBe(200);
      expect(await unfinished(w)).toEqual([]);
    });
    expect(await w.seen("stranger")).not.toContain("for my eyes only");
    await w.index();
    expect(await w.seen("stranger")).toContain("harmless");
  });
});

describe("a page that names no level", () => {
  const PAGE = `${PAGE_COLLECTION}/self`;
  const unnamed = (w: World) => {
    const { visibility: _level, ...page } = w.open.records.get(PAGE) ?? {};
    w.open.put(PAGE, page);
    return w.index();
  };
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET, picture: true },
    { rkey: OTHER, text: OTHER },
  ];

  test.each(FAULTS)(
    "gets it with its first card for fewer people, seen by nobody else meanwhile when a write %s",
    async (fault) => {
      for (let at = 1; ; at += 1) {
        const w = await world(CARDS);
        await unnamed(w);
        w.gate.plan(at, fault);
        await setCard(w, "friends").catch(() => undefined);
        w.gate.clear();
        const hit = w.gate.hit();
        // Before the change is recorded nothing has happened; from then on only friends may have the card.
        const recorded = (await secretOf(w))?.visibility === "friends";
        if (recorded) expect([at, beyond(await w.everyone(), toFriends)]).toEqual([at, []]);
        await settle(w);
        if (recorded) {
          expect([at, await w.everyone()]).toEqual([at, toFriends]);
          expect(w.open.records.get(PAGE)).toMatchObject({ visibility: "public" });
        } else expect([at, w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)]).toEqual([at, true]);
        if (!hit) break;
      }
    },
    60_000,
  );

  test("written anew by another app while it closes, or after, shows none of the member's private cards", async () => {
    for (const finished of [false, true]) {
      const w = await world(CARDS);
      const written = { $type: PAGE_COLLECTION, createdAt: NOW, cards: [] };
      if (!finished) w.open.setDown(true);
      await setPage(w, "followers");
      if (finished) await settle(w);
      w.open.setDown(false);
      w.open.put(PAGE, written);
      await w.index();
      if (finished) {
        await settle(w);
        expect(await w.everyone()).toEqual({ visitor: [], stranger: [], follower: [], friend: [] });
        expect([...w.open.records.keys()].filter((path) => path === `${CARD_COLLECTION}/${SECRET}`)).toEqual([]);
        continue;
      }
      // The member's own choice still stands: the page gets the level they asked for, and no more.
      await settle(w);
      expect(
        beyond(await w.everyone(), { ...toFriends, visitor: [], stranger: [], follower: [OTHER, SECRET] }),
      ).toEqual([]);
      expect(w.open.records.get(PAGE)).toMatchObject({ visibility: "followers" });
    }
  });

  test("whose record another app deleted while it closes shows nobody anything", async () => {
    const w = await world(CARDS);
    w.open.setDown(true);
    await setPage(w, "followers");
    w.open.records.delete(PAGE);
    await w.index();
    expect(await w.everyone()).toEqual({ visitor: [], stranger: [], follower: [], friend: [] });
  });
});

describe("while the index gets no events at all", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET, picture: true },
    { rkey: OTHER, text: OTHER },
  ];
  const NOBODY: Views = { visitor: [], stranger: [], follower: [], friend: [] };
  const remove = async (w: World, rkey = SECRET) => {
    const card = (await w.own()).cards.find((each) => each.rkey === rkey);
    return w.ask("/me/page/documents", "PATCH", { documents: [{ rkey, cid: card?.cid, delete: true }] });
  };
  const givenPicture = async (w: World) => {
    const given = await Promise.all((Object.keys(VIEWERS) as Viewer[]).map((each) => w.pictures(each)));
    return given.includes(true);
  };

  test.each([
    ["a page made less open", (w: World) => setPage(w, "only-me"), NOBODY],
    ["a card made less open", (w: World) => setCard(w, "only-me"), onlyOther],
    ["a deleted card", (w: World) => remove(w), onlyOther],
  ] as const)("%s is gone for everyone once the member is told, and stays gone", async (_what, change, left) => {
    const w = await world(CARDS);
    expect(await givenPicture(w)).toBe(true);
    const before = w.open.events();
    const answer = await change(w);
    expect(answer.status).toBe(200);
    expect(answer.body.stopped).toBeUndefined();
    for (let pass = 0; pass < 3; pass += 1) {
      expect(await w.everyone()).toEqual(left);
      expect(await givenPicture(w)).toBe(false);
      await w.finish();
    }
    await w.deliver(before);
    expect(await w.everyone()).toEqual(left);
    expect(await givenPicture(w)).toBe(false);
  });

  test("an edited card shows its old words until the index hears of the new ones", async () => {
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER },
    ]);
    const card = await secretOf(w);
    const edit = { documents: [{ rkey: SECRET, cid: card?.cid, audience: "public", text: "new words" }] };
    expect((await w.ask("/me/page/documents", "PATCH", edit)).body.saved).toHaveLength(1);
    expect(await w.seen("visitor")).toEqual([OTHER, SECRET]);
    await w.deliver(w.open.events());
    expect(await w.seen("visitor")).toEqual(["new words", OTHER]);
  });

  test.each([
    ["never closed", false],
    ["closed once, and published again by another app", true],
  ])("a delete the repo refuses leaves a card %s as it was", async (_what, closedBefore) => {
    const w = await world(CARDS);
    const older = w.open.events();
    if (closedBefore) {
      const [page, open] = [`${PAGE_COLLECTION}/self`, w.open.records.get(`${CARD_COLLECTION}/${SECRET}`)];
      const listed = w.open.records.get(page);
      await setCard(w, "only-me");
      await settle(w);
      for (const store of [w.closed, w.open]) {
        const at = store.records.get(page) as { cards: { uri: string }[] };
        store.put(page, { ...at, cards: at.cards.filter((entry) => !entry.uri.endsWith(SECRET)) });
      }
      w.closed.records.delete(`${CARD_COLLECTION}/${SECRET}`);
      w.open.put(`${IMAGE_COLLECTION}/pic`, older.get(`${IMAGE_COLLECTION}/pic`)?.value ?? {});
      w.open.put(`${CARD_COLLECTION}/${SECRET}`, structuredClone(open ?? {}));
      w.open.put(page, structuredClone(listed ?? {}));
      await w.index();
      expect(await w.seen("visitor")).toEqual([OTHER, SECRET]);
    }
    const card = await secretOf(w);
    const everyone = await w.everyone();
    // Another app writes to the page between the member's read and their delete.
    w.open.afterNextPage(() => w.open.put(`${CARD_COLLECTION}/unlisted`, { $type: CARD_COLLECTION }));
    const answer = await w.ask("/me/page/documents", "PATCH", {
      documents: [{ rkey: SECRET, cid: card?.cid, delete: true }],
    });
    expect(answer.body.conflicts).toHaveLength(1);
    expect(await w.everyone()).toEqual(everyone);
    await settle(w);
    expect(await w.everyone()).toEqual(everyone);
    expect(await unfinished(w)).toEqual([]);
    if (!closedBefore) return;
    // What the earlier close hid stays hidden.
    await w.index(older);
    expect(await w.seen("visitor")).not.toContain(SECRET);
  });

  test.each(FAULTS)("a delete that %s is never shown again once it landed", async (fault) => {
    for (let at = 1; ; at += 1) {
      const w = await world(CARDS);
      const card = await secretOf(w);
      w.gate.plan(at, fault);
      const documents = [{ rkey: SECRET, cid: card?.cid, delete: true }];
      const answer = await w.ask("/me/page/documents", "PATCH", { documents }).catch(() => undefined);
      w.gate.clear();
      if (!w.gate.hit()) break;
      const landed = !w.open.records.has(`${CARD_COLLECTION}/${SECRET}`);
      if (landed) expect([at, await w.everyone()]).toEqual([at, onlyOther]);
      else expect([at, answer?.body.deleted ?? []]).toEqual([at, []]);
      for (let pass = 0; pass < 3; pass += 1) await w.finish();
      if (landed) expect([at, await w.everyone()]).toEqual([at, onlyOther]);
      const kept = (await texts(w)).includes(SECRET);
      // Told that it is tried again: so it was. Not recorded: the card is the member's, and they can delete it.
      const [left] = (answer?.body.undeleted ?? []) as { again: boolean }[];
      if (left?.again === true) expect([at, kept]).toEqual([at, false]);
      if (kept) expect((await remove(w)).body.deleted).toHaveLength(1);
      for (let pass = 0; pass < 2; pass += 1) await w.finish();
      expect([at, await w.everyone()]).toEqual([at, onlyOther]);
      expect((await w.recorded()).filter(([, , state]) => state !== "finished")).toEqual([]);
    }
  });
});

describe("a picture in the public repo", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET, picture: true },
    { rkey: OTHER, text: OTHER },
  ];
  const [page, card] = [`${PAGE_COLLECTION}/self`, `${CARD_COLLECTION}/${SECRET}`];
  const givenTo = async (w: World) => {
    const viewers = Object.keys(VIEWERS) as Viewer[];
    const given = await Promise.all(viewers.map(async (each) => ((await w.pictures(each)) ? [each] : [])));
    return given.flat();
  };
  const ownerGiven = async (w: World) => {
    const [address] = await w.open.pictures();
    return (await w.ask(`/users/${w.owner}/images/${address}`)).status;
  };

  test("is given to everyone while a public card shows it", async () => {
    expect(await givenTo(await world(CARDS))).toEqual(Object.keys(VIEWERS) as Viewer[]);
  });

  test("is given only to its owner once its card is closed, though another record keeps it there", async () => {
    const w = await world(CARDS);
    // A card record the page does not list, so nobody is shown it.
    w.open.put(`${CARD_COLLECTION}/unlisted`, structuredClone(w.open.records.get(card) ?? {}));
    await setCard(w, "only-me");
    await settle(w);
    expect(await unfinished(w)).toEqual([]);
    expect(await w.open.pictures()).toHaveLength(1);
    expect(await givenTo(w)).toEqual([]);
    expect(await ownerGiven(w)).toBe(200);
  });

  test("is given only to its owner when no card shows it", async () => {
    const w = await world(CARDS);
    const record = w.open.records.get(page) as { cards: { uri: string }[] };
    w.open.put(page, { ...record, cards: record.cards.filter((entry) => !entry.uri.endsWith(SECRET)) });
    await w.deliver(w.open.events());
    expect(await givenTo(w)).toEqual([]);
    expect(await ownerGiven(w)).toBe(200);
  });

  test("is still given to everyone when one of the two cards that show it is closed", async () => {
    const w = await world(CARDS);
    const record = w.open.records.get(page) as { cards: { uri: string }[] };
    w.open.put(`${CARD_COLLECTION}/second`, structuredClone(w.open.records.get(card) ?? {}));
    w.open.put(page, {
      ...record,
      cards: [...record.cards, { uri: `at://${w.owner}/${CARD_COLLECTION}/second` }],
    });
    await w.deliver(w.open.events());
    await setCard(w, "only-me");
    await settle(w);
    await w.deliver(w.open.events());
    expect(await givenTo(w)).toEqual(Object.keys(VIEWERS) as Viewer[]);
  });
});

describe("a picture another app replaced under the same address", () => {
  const replace = (store: Store) => {
    const path = [...store.records.keys()].find((each) => each.startsWith(IMAGE_COLLECTION)) as string;
    store.put(path, { ...store.records.get(path), image: OTHER_BLOB });
  };
  const inPublic = (w: World) => [...w.open.records.keys()].filter((path) => /image|card\/secret/.test(path));
  const cardsAt = (level?: string): readonly Card[] => [
    { rkey: SECRET, text: SECRET, picture: true, ...(level === undefined ? {} : { level }) },
    { rkey: OTHER, text: OTHER },
  ];

  test.each(["only-me", "friends", "followers"])(
    "is not published with a card for %s that the member opens, and they are told",
    async (level) => {
      const w = await world(cardsAt(level));
      const before = await w.everyone();
      replace(w.closed);
      for (const [asked, keep] of [
        [null, undefined],
        ["public", undefined],
        [null, true],
      ] as const) {
        expect(await setCard(w, asked, keep)).toMatchObject({ status: 409, body: { code: "conflict" } });
        expect(inPublic(w)).toEqual([]);
        expect(await w.everyone()).toEqual(before);
        expect((await secretOf(w))?.visibility).toBe(level);
      }
      await settle(w);
      expect(inPublic(w)).toEqual([]);
      expect(await w.everyone()).toEqual(before);
    },
  );

  test.each([
    ["was public before", false],
    ["was never public", true],
  ])("is not published when the page opens, and the member is asked about its card, which %s", async (_what, never) => {
    const w = await world(cardsAt());
    await setPage(w, "only-me");
    await settle(w);
    if (never) await sql(`DELETE FROM app.page_narrowing WHERE did = '${w.owner}' AND card = '${SECRET}'`);
    replace(w.closed);
    expect((await setPage(w, "public")).status).toBe(200);
    for (const caughtUp of [false, true]) {
      if (caughtUp) await settle(w);
      expect(inPublic(w)).toEqual([]);
      expect(beyond(await w.everyone(), onlyOther)).toEqual([]);
      expect(await unfinished(w)).toEqual(["conflict"]);
    }
    expect(await w.everyone()).toEqual(onlyOther);
    expect(await w.finish()).toBe("done");
  });

  test("is given to nobody through a card that names the one before", async () => {
    const w = await world(cardsAt("followers"));
    expect(await w.pictures("follower")).toBe(true);
    replace(w.closed);
    for (const viewer of Object.keys(VIEWERS) as Viewer[])
      expect([viewer, await w.pictures(viewer)]).toEqual([viewer, false]);
  });

  test("never keeps a card from being closed, and leaves the repo with it", async () => {
    const w = await world(cardsAt());
    replace(w.open);
    expect((await setCard(w, "only-me")).status).toBe(200);
    await settle(w);
    expect(inPublic(w)).toEqual([]);
    expect(await w.closed.pictures()).toHaveLength(1);
    expect(await unfinished(w)).toEqual([]);
    expect(await w.everyone()).toEqual(onlyOther);
  });
});

describe("a deletion of a card that never was", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER },
  ];
  const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
  const remove = (w: World, keys: readonly string[], cid = CID) =>
    w.ask("/me/page/documents", "PATCH", { documents: keys.map((rkey) => ({ rkey, cid, delete: true })) });
  const LETTERS = "bcdefghijklmnopqrstuvwxyz";
  const madeUp = (count: number, from = "z") =>
    Array.from(
      { length: count },
      (_, n) => `3jzfcijpj2${from}${LETTERS[Math.floor(n / LETTERS.length)]}${LETTERS[n % LETTERS.length]}`,
    );
  const rows = async (w: World) => (await w.recorded()).filter(([card]) => !String(card).startsWith("/"));
  const cidOf = async (w: World) => (await w.own()).cards.find((card) => card.rkey === SECRET)?.cid;

  test("is answered as none, and its row holds nothing back once the server says there is none", async () => {
    const w = await world(CARDS);
    const { status, body } = await remove(w, madeUp(5));
    expect([status, body.undeleted]).toEqual([200, undefined]);
    expect(body.refused).toHaveLength(5);
    await settle(w);
    expect((await rows(w)).map(([, , state]) => state)).toEqual(Array<string>(5).fill("finished"));
    expect(JSON.stringify(await w.own())).not.toContain('"unfinished"');
  });

  test("stays hidden when the server is at an earlier state than the index", async () => {
    const w = await world(CARDS);
    const cid = (await cidOf(w)) as string;
    const later = new Map([...w.open.events()].map(([path, each]) => [path, { ...each, rev: "3n3pzzzzzzzzz" }]));
    w.open.records.delete(`${CARD_COLLECTION}/${SECRET}`);
    const page = w.open.records.get(`${PAGE_COLLECTION}/self`) as { cards: unknown[] };
    w.open.put(`${PAGE_COLLECTION}/self`, { ...page, cards: page.cards.slice(1) });
    await w.deliver(later);
    await remove(w, [SECRET], cid);
    for (let pass = 0; pass < 3; pass += 1) await w.finish();
    expect(await w.everyone()).toEqual(onlyOther);
    // An earlier state ends nothing, and its head is not moved.
    expect((await rows(w)).map(([, , state]) => state)).toEqual(["settling"]);
    // As if the server had come past that revision, which no write here reaches.
    await w.index();
    await sql(`UPDATE app.page_narrowing SET rev = (SELECT max(rev) FROM appview.record WHERE did = '${w.owner}')
      WHERE did = '${w.owner}' AND rev = '3n3pzzzzzzzzz'`);
    await settle(w);
    expect(await w.everyone()).toEqual(onlyOther);
    expect((await rows(w)).map(([, , state]) => state)).toEqual(["finished"]);
  });

  test("is held while the server is away, and finished by the page job after it", async () => {
    const w = await world(CARDS);
    w.gate.setAway(true);
    expect((await remove(w, madeUp(5))).body.undeleted).toHaveLength(5);
    await settle(w);
    expect((await rows(w)).map(([, , state]) => state)).toEqual(Array<string>(5).fill("moving"));
    w.gate.setAway(false);
    await settle(w);
    expect((await rows(w)).map(([, , state]) => state)).toEqual(Array<string>(5).fill("finished"));
  });

  test("is refused once the member has more on record than both stores have places, and records none of it", async () => {
    const w = await world(CARDS);
    w.gate.setAway(true);
    for (const from of ["x", "y"]) expect((await remove(w, madeUp(100, from))).status).toBe(200);
    expect(await remove(w, madeUp(1))).toMatchObject({ status: 503, body: { code: "busy" } });
    expect(await rows(w)).toHaveLength(200);
    // One that is there already can be asked for again.
    expect((await remove(w, madeUp(1, "x"))).status).toBe(200);
    w.gate.setAway(false);
    await settle(w);
    // Nor are there ever more of them.
    expect((await remove(w, madeUp(1))).status).toBe(503);
    expect(await rows(w)).toHaveLength(200);
    // They keep the member from deleting no card that is there.
    const documents = [{ rkey: SECRET, cid: (await secretOf(w))?.cid, delete: true }];
    expect((await w.ask("/me/page/documents", "PATCH", { documents })).body).toMatchObject({
      deleted: [{ rkey: SECRET }],
    });
  }, 30_000);

  test("hides the card still when the index hears of it only later", async () => {
    const w = await world(CARDS);
    const old = w.open.events();
    w.open.records.delete(`${CARD_COLLECTION}/${SECRET}`);
    const page = w.open.records.get(`${PAGE_COLLECTION}/self`) as { cards: unknown[] };
    w.open.put(`${PAGE_COLLECTION}/self`, { ...page, cards: page.cards.slice(1) });
    await sql(`DELETE FROM appview.record WHERE did = '${w.owner}'`);
    await remove(w, [SECRET]);
    for (let pass = 0; pass < 3; pass += 1) await w.finish();
    await w.deliver(old);
    expect(await w.everyone()).toEqual(onlyOther);
  });

  test("stays on record while others could still be shown the card", async () => {
    const w = await world(CARDS);
    // Another app deleted it, and the index has not heard of that.
    w.open.records.delete(`${CARD_COLLECTION}/${SECRET}`);
    const page = w.open.records.get(`${PAGE_COLLECTION}/self`) as { cards: unknown[] };
    w.open.put(`${PAGE_COLLECTION}/self`, { ...page, cards: page.cards.slice(1) });
    await remove(w, [SECRET]);
    for (let pass = 0; pass < 3; pass += 1) await w.finish();
    expect(await w.everyone()).toEqual(onlyOther);
    expect(await rows(w)).toEqual([[SECRET, "only-me", "finished"]]);
  });

  test.each(FAULTS)(
    "a real one stays on record when a write of it %s",
    async (fault) => {
      let at = 1;
      for (; at < 30; at += 1) {
        const w = await world(CARDS);
        const cid = (await cidOf(w)) as string;
        w.gate.plan(at, fault);
        await remove(w, [SECRET], cid).catch((error: unknown) => {
          if (!(error instanceof Gone)) throw error;
        });
        const hit = w.gate.hit();
        w.gate.clear();
        await w.cutLock();
        // Asked for again, as the member may, over whatever is on record.
        await remove(w, [SECRET], cid);
        for (let pass = 0; pass < 3; pass += 1) await w.finish();
        // The index hears of nothing: only the row keeps the card from others.
        expect(await w.everyone()).toEqual(onlyOther);
        expect((await rows(w)).map(([card]) => card)).toEqual([SECRET]);
        await w.index();
        expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(false);
        if (!hit) break;
      }
      expect(at).toBeGreaterThan(1);
      expect(at).toBeLessThan(30);
    },
    60_000,
  );

  test("one that was sent and got no answer is never taken for one that never was", async () => {
    const w = await world(CARDS);
    const cid = (await cidOf(w)) as string;
    // It lands, and the index hears of the end before the job looks.
    w.gate.plan(await landingAt(w, cid), "lands but its answer is lost");
    await remove(w, [SECRET], cid);
    w.gate.clear();
    const old = w.open.events();
    await w.index();
    for (let pass = 0; pass < 3; pass += 1) await w.finish();
    expect((await rows(w)).map(([card]) => card)).toEqual([SECRET]);
    expect(old.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(false);
  });

  /** Which write of a deletion is the repo's commit. */
  const landingAt = async (_w: World, _cid: string): Promise<number> => {
    for (let at = 1; at < 30; at += 1) {
      const w = await world(CARDS);
      w.gate.plan(at, "is refused");
      await remove(w, [SECRET], (await cidOf(w)) as string).catch(() => undefined);
      w.gate.clear();
      if (w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)) {
        const next = await world(CARDS);
        next.gate.plan(at, "lands but its answer is lost");
        await remove(next, [SECRET], (await cidOf(next)) as string).catch(() => undefined);
        next.gate.clear();
        if (!next.open.records.has(`${CARD_COLLECTION}/${SECRET}`)) return at;
      }
    }
    throw new Error("no commit");
  };
});

describe("a picture no public card shows any more", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET, picture: true },
    { rkey: OTHER, text: OTHER },
  ];
  /** The same picture on both cards. */
  const SHARED: readonly Card[] = [
    { rkey: SECRET, text: SECRET, picture: true },
    { rkey: OTHER, text: OTHER, picture: true },
  ];
  const cidOf = async (w: World, rkey: string) => (await w.own()).cards.find((card) => card.rkey === rkey)?.cid;
  const save = (w: World, ...drafts: readonly object[]) => w.ask("/me/page/documents", "PATCH", { documents: drafts });
  const deleteCard = async (w: World, rkey = SECRET) => save(w, { rkey, cid: await cidOf(w, rkey), delete: true });
  const pictureKeys = (store: World["open"]) =>
    [...store.records.keys()].filter((path) => path.startsWith(`${IMAGE_COLLECTION}/`));
  /** `rkey` as a text card that shows its picture in its words. */
  const asText = async (w: World, rkey: string) => {
    const [address] = pictureKeys(w.open);
    const uri = `at://${w.owner}/${address}`;
    const image = { uri, cid: await w.open.cid(address as string) };
    const card = w.open.records.get(`${CARD_COLLECTION}/${rkey}`) as Record<string, unknown>;
    w.open.put(`${CARD_COLLECTION}/${rkey}`, {
      ...card,
      content: {
        $type: "sh.unset.md.defs#document",
        text: `Before ![A shore](${uri})`,
        images: [{ image, alt: "A shore" }],
      },
    });
    await w.index();
  };
  const moved = async (w: World) => {
    expect(pictureKeys(w.open)).toEqual([]);
    expect(await w.closed.pictures()).toHaveLength(1);
    const library = await w.ask("/me/pictures");
    expect(library.body.data).toMatchObject([{ records: [{ store: "private" }], uses: [] }]);
  };

  test("leaves the repo when a save deletes its card, and stays in the member's library", async () => {
    const w = await world(CARDS);
    expect((await deleteCard(w)).body).toMatchObject({ deleted: [{ rkey: SECRET }] });
    await moved(w);
  });

  test("leaves the repo when the words of its card stop naming it", async () => {
    const w = await world(CARDS);
    await asText(w, SECRET);
    const saved = await save(w, { rkey: SECRET, cid: await cidOf(w, SECRET), text: "Only words", audience: "public" });
    expect(saved.body).toMatchObject({ saved: [{ rkey: SECRET }] });
    expect(w.open.records.get(`${CARD_COLLECTION}/${SECRET}`)?.content).toEqual({
      $type: "sh.unset.md.defs#document",
      text: "Only words",
    });
    await moved(w);
  });

  test("is served to its owner alone once the words of the card that lists it do not show it", async () => {
    const w = await world(CARDS);
    await asText(w, SECRET);
    const [address = ""] = pictureKeys(w.open);
    const path = `/users/${w.owner}/images/${address.split("/")[1]}/${await w.open.cid(address)}`;
    const asked = async () => [(await w.ask(path)).status, (await w.askAs("stranger", path)).status];
    expect(await asked()).toEqual([200, 200]);
    // As another app can write it: unset's own save takes the entry away.
    const at = `${CARD_COLLECTION}/${SECRET}`;
    const card = w.open.records.get(at) as { content: object };
    w.open.put(at, { ...card, content: { ...card.content, text: "Only words" } });
    await w.index();
    expect(await asked()).toEqual([200, 404]);
  });

  test("stays while the words still name it", async () => {
    const w = await world(CARDS);
    await asText(w, SECRET);
    const text = String((w.open.records.get(`${CARD_COLLECTION}/${SECRET}`)?.content as { text: string }).text);
    await save(w, { rkey: SECRET, cid: await cidOf(w, SECRET), text: `${text} and after`, audience: "public" });
    expect(pictureKeys(w.open)).toHaveLength(1);
    expect(w.closed.uploads()).toBe(0);
  });

  test("leaves the repo when a pictures card is saved without it", async () => {
    const w = await world(CARDS);
    const content = { kind: "pictures", images: [] };
    const saved = await save(w, { rkey: SECRET, cid: await cidOf(w, SECRET), content, audience: "public" });
    expect(saved.body).toMatchObject({ saved: [{ rkey: SECRET }] });
    await moved(w);
  });

  test("is not brought back into the library while its own deletion is waiting", async () => {
    const w = await world(CARDS);
    const [picture] = (await w.ask("/me/pictures")).body.data as { file: string }[];
    const cid = await cidOf(w, SECRET);
    w.gate.setAway(true);
    expect((await w.ask(`/me/pictures/${picture?.file}?records=pic`, "DELETE")).status).toBe(202);
    w.gate.setAway(false);
    expect((await save(w, { rkey: SECRET, cid, delete: true })).body).toMatchObject({ deleted: [{ rkey: SECRET }] });
    expect(await w.closed.pictures()).toEqual([]);
    await settle(w);
    expect([pictureKeys(w.open), await w.closed.pictures()]).toEqual([[], []]);
  });

  test("stays while another public card shows it", async () => {
    const w = await world(SHARED);
    const [first] = pictureKeys(w.open);
    expect((await deleteCard(w)).body).toMatchObject({ deleted: [{ rkey: SECRET }] });
    expect(pictureKeys(w.open)).toEqual([first as string]);
    expect((await deleteCard(w, OTHER)).body).toMatchObject({ deleted: [{ rkey: OTHER }] });
    await moved(w);
  });

  test("stays when the sign-in has no space to keep it in", async () => {
    const w = await world(CARDS);
    const cid = await cidOf(w, SECRET);
    w.closed.withoutPermission();
    expect((await save(w, { rkey: SECRET, cid, delete: true })).body).toMatchObject({ deleted: [{ rkey: SECRET }] });
    expect(pictureKeys(w.open)).toHaveLength(1);
  });

  describe("goes only once the space is known to have it", () => {
    const path = `${IMAGE_COLLECTION}/pic`;
    /** The picture is in the repo still, and the page job comes back for it. */
    const waits = async (w: World) => {
      await w.look();
      // Nothing else is left, so the job may come less and less often.
      expect(await w.finish()).toBe("pictures");
      expect(pictureKeys(w.open)).toEqual([path]);
      expect(await w.owes()).toBe(true);
    };

    test("not while a record there has no file to read", async () => {
      const w = await world(CARDS);
      w.closed.put(path, structuredClone(w.open.records.get(path) ?? {}));
      w.closed.loseFiles();
      expect((await deleteCard(w)).body).toMatchObject({ deleted: [{ rkey: SECRET }] });
      await waits(w);
      w.closed.loseFiles(false);
      await w.look();
      await moved(w);
      expect(await w.owes()).toBe(false);
    });

    test("not while the copy sent there is stored as another file", async () => {
      const w = await world(CARDS);
      w.closed.storeAs(OTHER_BLOB);
      await deleteCard(w);
      await waits(w);
      expect(await w.closed.pictures()).toEqual([]);
    });

    test("nor when the picture cannot be read in the repo", async () => {
      const w = await world(CARDS);
      w.open.loseFiles();
      await deleteCard(w);
      await waits(w);
    });

    test("when its card is closed and the space has the same card without the picture", async () => {
      const w = await world(CARDS);
      const card = structuredClone(w.open.records.get(`${CARD_COLLECTION}/${SECRET}`) ?? {});
      const { cards: _public, ...page } = w.open.records.get(`${PAGE_COLLECTION}/self`) ?? {};
      w.closed.put(`${CARD_COLLECTION}/${SECRET}`, card);
      w.closed.put(`${PAGE_COLLECTION}/self`, {
        ...page,
        cards: [{ uri: `at://${w.owner}/${CARD_COLLECTION}/${SECRET}`, visibility: "only-me" }],
      });
      expect((await setCard(w, "only-me")).status).toBe(200);
      await settle(w);
      expect(pictureKeys(w.open)).toEqual([]);
      const [use] = namedImages(w.closed.records.get(`${CARD_COLLECTION}/${SECRET}`)?.content);
      const address = use?.uri.slice(`at://${w.owner}/${IMAGE_COLLECTION}/`.length);
      expect(await w.closed.pictures()).toContain(`${address}/${use?.cid}`);
    });

    test("and the member is told until it is private, whichever change took it off the last public card", async () => {
      const changes: readonly ((w: World) => Promise<{ body: Record<string, unknown> }>)[] = [
        (w) => setCard(w, "only-me"),
        (w) => setPage(w, "only-me"),
        (w) => deleteCard(w),
      ];
      const told = async (w: World) => (await w.ask("/me/page/documents")).body.picturesPublic;
      for (const change of changes) {
        const w = await world(CARDS);
        expect(await told(w)).toBeUndefined();
        w.closed.loseFiles();
        expect((await change(w)).body.picturesPublic).toBe(true);
        expect(await told(w)).toBe(true);
        w.closed.loseFiles(false);
        await w.look();
        expect(await told(w)).toBeUndefined();
        const clean = await world(CARDS);
        expect((await change(clean)).body.picturesPublic).toBeUndefined();
      }
    });

    test("and a publication owed for another reason says nothing of pictures", async () => {
      const w = await world(SHARED);
      for (const space of Object.values(w.spaces)) space.setDown(true);
      expect((await setCard(w, "friends")).status).toBe(200);
      expect(await w.owes()).toBe(true);
      expect((await w.ask("/me/page/documents")).body.picturesPublic).toBeUndefined();
    });

    test("not when its card is closed and the copy cannot be read", async () => {
      const w = await world(CARDS);
      w.closed.loseFiles();
      expect((await setCard(w, "only-me")).status).toBe(200);
      await settle(w);
      expect(await w.everyone()).toEqual(onlyOther);
      await waits(w);
      expect(await unfinished(w)).toEqual([]);
    });

    test("not while the list of public cards may be missing one", async () => {
      const w = await world(SHARED);
      const cid = await cidOf(w, SECRET);
      w.open.endEarly(CARD_COLLECTION);
      await save(w, { rkey: SECRET, cid, delete: true });
      await waits(w);
      w.open.endEarly();
      await settle(w);
      expect(pictureKeys(w.open)).toEqual([path]);
      expect(await w.owes()).toBe(false);
    });

    test.each([
      [
        "inside another picture's use",
        (use: object) => ({ image: { uri: "at://did:plc:x/a/b", cid: "c" }, more: { use } }),
      ],
      ["as an address alone", (use: { image: { uri: string } }) => ({ background: use.image.uri })],
    ])("not while a card of a kind nobody here knows names it %s", async (_how, shape) => {
      const w = await world(CARDS);
      const { images } = w.open.records.get(`${CARD_COLLECTION}/${SECRET}`)?.content as { images: [never] };
      w.open.put(`${CARD_COLLECTION}/unknown`, {
        $type: CARD_COLLECTION,
        content: { $type: "com.example.kind", ...shape(images[0]) },
      });
      await deleteCard(w);
      await settle(w);
      expect(pictureKeys(w.open)).toEqual([path]);
    });

    test("and with its new address in the words of a private card, when it cannot keep the old one", async () => {
      const w = await world(CARDS);
      await asText(w, SECRET);
      const text = structuredClone(w.open.records.get(`${CARD_COLLECTION}/${SECRET}`) ?? {});
      w.closed.put(`${CARD_COLLECTION}/mine`, text);
      w.closed.put(path, { ...w.open.records.get(path), image: OTHER_BLOB });
      await deleteCard(w);
      expect(pictureKeys(w.open)).toEqual([]);
      const content = w.closed.records.get(`${CARD_COLLECTION}/mine`)?.content;
      const read = parseDocument(content);
      if (!read.ok) throw new Error(read.code);
      const address = read.document.images?.[0]?.image;
      expect(address?.uri).not.toEndWith("/pic");
      expect(read.document.text).toContain(address?.uri ?? "nothing");
      expect(await w.closed.pictures()).toContain(`${address?.uri.split("/").at(-1)}/${address?.cid}`);
    });

    test("not when another app puts it on a card before the deletion arrives", async () => {
      const w = await world(CARDS);
      const card = structuredClone(w.open.records.get(`${CARD_COLLECTION}/${SECRET}`) ?? {});
      const cid = await cidOf(w, SECRET);
      const stop = w.gate.stopAt("a write to the repo", 2);
      const saving = save(w, { rkey: SECRET, cid, delete: true });
      await stop.reached;
      w.open.put(`${CARD_COLLECTION}/theirs`, card);
      stop.resume();
      await saving;
      await w.look();
      expect(pictureKeys(w.open)).toEqual([path]);
    });

    test("after the next sign-in, when this one may not write there, and nothing is tried before it", async () => {
      const w = await world(CARDS);
      const cid = await cidOf(w, SECRET);
      w.closed.withoutPermission();
      expect((await save(w, { rkey: SECRET, cid, delete: true })).body).toMatchObject({ deleted: [{ rkey: SECRET }] });
      expect(await w.owes()).toBe(true);
      const before = w.open.pictureListings();
      for (let pass = 0; pass < 3; pass += 1) await w.look();
      expect(w.open.pictureListings()).toBe(before);
      expect(pictureKeys(w.open)).toEqual([path]);
      w.closed.withoutPermission(false);
      await w.signIn();
      await moved(w);
      expect(await w.owes()).toBe(false);
    });
  });

  test.each(["before a write", "a write to the repo", "a write to a space"] as const)(
    "is moved by the page job whichever %s the member's server stopped at",
    async (place) => {
      let at = 1;
      for (; at < 30; at += 1) {
        const w = await world(CARDS);
        const cid = await cidOf(w, SECRET);
        const stop = w.gate.stopAt(place, at);
        const saving = save(w, { rkey: SECRET, cid, delete: true });
        if ((await Promise.race([stop.reached.then(() => "stopped"), saving.then(() => "over")])) === "over") break;
        w.gate.setAway(true);
        stop.resume();
        await saving;
        w.gate.setAway(false);
        await w.look();
        await settle(w);
        expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(false);
        await moved(w);
      }
      expect(at).toBeGreaterThan(1);
      expect(at).toBeLessThan(30);
    },
    60_000,
  );

  test("is moved with a card the page job deletes, and one left there before goes with the next save", async () => {
    const w = await world(CARDS);
    const cid = await cidOf(w, SECRET);
    w.gate.setAway(true);
    await save(w, { rkey: SECRET, cid, delete: true });
    w.gate.setAway(false);
    await settle(w);
    await moved(w);
    const left = await world(CARDS);
    left.open.records.delete(`${CARD_COLLECTION}/${SECRET}`);
    expect(pictureKeys(left.open)).toHaveLength(1);
    await save(left, { rkey: OTHER, cid: await cidOf(left, OTHER), text: "New words", audience: "public" });
    await moved(left);
  });

  describe("and is then put back", () => {
    type Content = { readonly text: string; readonly images: readonly object[] };
    const contentOf = (w: World, rkey = SECRET) =>
      w.open.records.get(`${CARD_COLLECTION}/${rkey}`)?.content as Content | undefined;
    const NEW_CARD = { rkey: "", cid: "", key: "3jzfcijpj2z2a" };
    /** The versions of the pictures in `content`, as an editor that read it sends them. */
    const versionsIn = (content: Content) => content.images.map((use) => (use as { image: object }).image);
    /** `was`: the content the editor had these words from. */
    const write = async (w: World, text: string, was?: Content) =>
      save(w, {
        rkey: SECRET,
        cid: await cidOf(w, SECRET),
        text,
        audience: "public",
        ...(was === undefined ? {} : { pictures: versionsIn(was) }),
      });
    /** The pictures card's body as the editor read it. */
    const bodyOf = async (w: World) => {
      const card = (await w.own()).cards.find(({ rkey }) => rkey === SECRET) as unknown as { images: object[] };
      return { kind: "pictures", images: card.images };
    };

    test("a text saved again as it was takes its picture from the library", async () => {
      const w = await world(CARDS);
      await asText(w, SECRET);
      const before = contentOf(w) as Content;
      const keys = pictureKeys(w.open);
      await write(w, "Only words");
      await moved(w);
      expect((await write(w, before.text, before)).body).toMatchObject({ saved: [{ rkey: SECRET }], refused: [] });
      expect(contentOf(w)).toEqual(before);
      expect(pictureKeys(w.open)).toEqual(keys);
      const library = await w.ask("/me/pictures");
      expect(library.body.data).toMatchObject([{ uses: [{ store: "public", card: SECRET }] }]);
      // Again and again leaves one copy in the space.
      await write(w, "Only words");
      await moved(w);
    });

    test("a picture undone on a pictures card, or on a card deleted meanwhile, comes back", async () => {
      const w = await world(CARDS);
      const content = await bodyOf(w);
      const cid = await cidOf(w, SECRET);
      await save(w, { rkey: SECRET, cid, content: { kind: "pictures", images: [] }, audience: "public" });
      await moved(w);
      const back = await save(w, { rkey: SECRET, cid: await cidOf(w, SECRET), content, audience: "public" });
      expect(back.body).toMatchObject({ saved: [{ rkey: SECRET }], refused: [] });
      expect(await bodyOf(w)).toEqual(content);
      await deleteCard(w);
      await moved(w);
      const again = await save(w, { ...NEW_CARD, content, audience: "public" });
      expect(again.body).toMatchObject({ saved: [{ index: 0 }], refused: [] });
      expect(pictureKeys(w.open)).toHaveLength(1);
    });

    test("one save may put it back on two cards", async () => {
      const w = await world(CARDS);
      await asText(w, SECRET);
      const { text, images } = contentOf(w) as Content;
      const back = { text, pictures: versionsIn({ text, images }), audience: "public" };
      await write(w, "Only words");
      const both = await save(
        w,
        { rkey: SECRET, cid: await cidOf(w, SECRET), ...back },
        { rkey: OTHER, cid: await cidOf(w, OTHER), ...back },
      );
      expect(both.body).toMatchObject({ saved: [{ rkey: SECRET }, { rkey: OTHER }], refused: [], conflicts: [] });
      expect(contentOf(w, OTHER)?.images).toEqual(contentOf(w)?.images);
      expect(pictureKeys(w.open)).toHaveLength(1);
    });

    test("is taken from wherever it is when the member's server stopped before it was moved", async () => {
      let at = 1;
      for (; at < 30; at += 1) {
        const w = await world(CARDS);
        await asText(w, SECRET);
        const before = contentOf(w) as Content;
        const stop = w.gate.stopAt("before a write", at);
        const saving = write(w, "Only words");
        if ((await Promise.race([stop.reached.then(() => "stopped"), saving.then(() => "over")])) === "over") break;
        w.gate.setAway(true);
        stop.resume();
        await saving;
        w.gate.setAway(false);
        expect((await write(w, before.text, before)).body).toMatchObject({ saved: [{ rkey: SECRET }], refused: [] });
        await w.look();
        await settle(w);
        expect(contentOf(w)).toEqual(before);
        expect(pictureKeys(w.open)).toHaveLength(1);
      }
      expect(at).toBeGreaterThan(1);
      expect(at).toBeLessThan(30);
    }, 60_000);

    test("another picture that has its address by now is never put there instead", async () => {
      const w = await world(CARDS);
      await asText(w, SECRET);
      const before = contentOf(w) as Content;
      await write(w, "Only words");
      await moved(w);
      const [path] = pictureKeys(w.closed) as [string];
      const kept = w.closed.records.get(path);
      w.closed.put(path, { ...kept, image: OTHER_BLOB });
      const refused = { saved: [], refused: [{ rkey: SECRET, code: "image_address" }] };
      expect((await write(w, before.text, before)).body).toMatchObject(refused);
      // An editor that does not say which version it had is not answered with a guess either.
      expect((await write(w, before.text)).body).toMatchObject(refused);
      const content = { kind: "pictures", images: before.images };
      expect((await save(w, { ...NEW_CARD, content, audience: "public" })).body).toMatchObject({
        saved: [],
        refused: [{ index: 0, code: "image_new" }],
      });
      expect(pictureKeys(w.open)).toEqual([]);
      // Its own version kept under another key is the one that comes back.
      w.closed.put(`${IMAGE_COLLECTION}/kept`, kept as Record<string, unknown>);
      expect((await write(w, before.text, before)).body).toMatchObject({ saved: [{ rkey: SECRET }], refused: [] });
      expect(contentOf(w)).toEqual(before);
      expect(w.open.records.get(path)).toEqual(kept);
    });

    test("comes back without the metadata it is kept with in the space", async () => {
      const w = await world(CARDS);
      await asText(w, SECRET);
      const before = contentOf(w) as Content;
      await write(w, "Only words");
      await moved(w);
      w.closed.withMetadata();
      expect((await write(w, before.text, before)).body).toMatchObject({ saved: [{ rkey: SECRET }], refused: [] });
      const [path] = pictureKeys(w.open) as [string];
      expect(w.open.records.get(path)?.image).toEqual(CLEAN_BLOB);
      expect(versionsIn(contentOf(w) as Content)).toEqual([
        { uri: `at://${w.owner}/${path}`, cid: await w.open.cid(path) },
      ]);
    });

    test("is not lost to a clean-up of another copy of the API that lost the page meanwhile", async () => {
      // The first write to the repo is the card's own; what comes after it is the clean-up.
      for (const [place, first] of [
        ["a write to the repo", 2],
        ["a write to a space", 1],
      ] as const) {
        let at: number = first;
        for (; at < 20; at += 1) {
          const w = await world(CARDS);
          await asText(w, SECRET);
          const before = contentOf(w) as Content;
          const stop = w.gate.stopAt(place, at);
          const late = write(w, "Only words").catch(() => undefined);
          if ((await Promise.race([stop.reached.then(() => "stopped"), late.then(() => "over")])) === "over") break;
          // Its delete, or its copy to the space, is on its way while the other one saves the card as it was.
          await w.cutLock();
          const back = await write(w, before.text, before);
          expect([place, at, back.body]).toMatchObject([place, at, { saved: [{ rkey: SECRET }], refused: [] }]);
          stop.resume();
          await late;
          for (const when of ["at once", "later"]) {
            expect([place, at, when, contentOf(w)]).toEqual([place, at, when, before]);
            expect([place, at, when, pictureKeys(w.open).length]).toEqual([place, at, when, 1]);
            await w.look();
            await settle(w);
          }
        }
        expect([place, at > first && at < 20]).toEqual([place, true]);
      }
    }, 60_000);

    test("someone else's picture, one that never was and one being deleted stay refused", async () => {
      const w = await world(CARDS);
      await asText(w, SECRET);
      const before = contentOf(w) as Content;
      const { text } = before;
      const pictures = versionsIn(before);
      const [picture] = (await w.ask("/me/pictures")).body.data as { file: string }[];
      await write(w, "Only words");
      const refused = { saved: [], refused: [{ rkey: SECRET, code: "image_address" }] };
      const theirs = JSON.parse(JSON.stringify(before).replaceAll(w.owner, did("somebodyelse"))) as Content;
      expect((await write(w, theirs.text, theirs)).body).toMatchObject(refused);
      expect((await write(w, `![x](at://${w.owner}/${IMAGE_COLLECTION}/3jzfcijpj2zzz)`)).body).toMatchObject(refused);
      const cid = await cidOf(w, SECRET);
      w.gate.setAway(true);
      expect((await w.ask(`/me/pictures/${picture?.file}?records=pic`, "DELETE")).status).toBe(202);
      w.gate.setAway(false);
      expect((await save(w, { rkey: SECRET, cid, text, pictures, audience: "public" })).body).toMatchObject(refused);
      expect(pictureKeys(w.open)).toEqual([]);
    });
  });
});

describe("a private picture that carries metadata", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET, picture: true, level: "only-me" },
    { rkey: OTHER, text: OTHER },
  ];
  const begin = async () => {
    const w = await world(CARDS);
    w.closed.withMetadata();
    return w;
  };
  const publicFiles = (w: World) =>
    [...w.open.records].flatMap(([path, record]) => (path.startsWith(`${IMAGE_COLLECTION}/`) ? [record.image] : []));

  test("becomes public with its card, without the metadata, and the card can go back", async () => {
    const w = await begin();
    expect((await setCard(w, "public")).status).toBe(200);
    expect(publicFiles(w)).toEqual([CLEAN_BLOB]);
    await w.index();
    expect(await w.seen("visitor")).toEqual([OTHER, SECRET]);
    expect(await w.pictures("visitor")).toBe(true);
    expect((await setCard(w, "only-me")).status).toBe(200);
    await settle(w);
    await w.index();
    expect(publicFiles(w)).toEqual([]);
    expect((await secretOf(w))?.visibility).toBe("only-me");
    expect(await w.pictures("visitor")).toBe(false);
  });

  test.each(["public", "only-me"])(
    "wherever its card stopped on the way, it can be made %s",
    async (level) => {
      let at = 1;
      for (; at < 30; at += 1) {
        const w = await begin();
        const stop = w.gate.stopAt("before a write", at);
        const opening = setCard(w, "public");
        if ((await Promise.race([stop.reached.then(() => "stopped"), opening.then(() => "over")])) === "over") break;
        w.gate.setAway(true);
        stop.resume();
        await opening;
        w.gate.setAway(false);
        expect([at, (await setCard(w, level)).status]).toEqual([at, 200]);
        await settle(w);
        expect([at, publicFiles(w)]).toEqual([at, level === "public" ? [CLEAN_BLOB] : []]);
        expect([at, await unfinished(w), (await texts(w)).toSorted()]).toEqual([at, [], [OTHER, SECRET]]);
      }
      expect(at).toBeGreaterThan(1);
      expect(at).toBeLessThan(30);
    },
    60_000,
  );
});

describe("when a process loses the page's lease and another takes it", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET, picture: true },
    { rkey: OTHER, text: OTHER },
  ];
  const all: Views = {
    visitor: [OTHER, SECRET],
    stranger: [OTHER, SECRET],
    follower: [OTHER, SECRET],
    friend: [OTHER, SECRET],
  };
  const nobody: Views = { visitor: [], stranger: [], follower: [], friend: [] };
  const opened = () => world(CARDS);
  /** The card is in both stores, and its change still to finish. */
  const halfClosed = async () => {
    const w = await world(CARDS);
    w.open.setDown(true);
    await setCard(w, "only-me");
    w.open.setDown(false);
    return w;
  };
  const closedBy = (change: (w: World) => Promise<unknown>) => async () => {
    const w = await world(CARDS);
    await change(w);
    await settle(w);
    return w;
  };
  const closeCard = (w: World) => setCard(w, "only-me");
  const openCard = (w: World) => setCard(w, null);
  const closePage = (w: World) => setPage(w, "only-me");
  const openPage = (w: World) => setPage(w, "public");
  const work = async (w: World) => ({ status: (await w.finish()) === "done" ? 200 : 503 });
  const PAIRS: readonly {
    readonly name: string;
    readonly begin: () => Promise<World>;
    readonly first: (w: World) => Promise<unknown>;
    readonly second: (w: World) => Promise<{ status: number }>;
    /** What the second ask, the member's latest, lets each viewer see. */
    readonly most: Views;
  }[] = [
    { name: "closing a card, then opening it", begin: opened, first: closeCard, second: openCard, most: all },
    { name: "finishing a close, then opening the card", begin: halfClosed, first: work, second: openCard, most: all },
    {
      name: "opening a card, then closing it",
      begin: closedBy(closeCard),
      first: openCard,
      second: closeCard,
      most: onlyOther,
    },
    {
      name: "opening a half-closed card, then closing it",
      begin: halfClosed,
      first: openCard,
      second: closeCard,
      most: onlyOther,
    },
    { name: "two workers finishing one close", begin: halfClosed, first: work, second: work, most: onlyOther },
    { name: "closing a page, then opening it", begin: opened, first: closePage, second: openPage, most: all },
    {
      name: "opening a page, then closing it",
      begin: closedBy(closePage),
      first: openPage,
      second: closePage,
      most: nobody,
    },
  ];
  /**
   * Whether `ask` went through, asked again while it is answered 503. On a busy machine the page's turn may not come in
   * time, or be lost: the member is then told that it was not saved, and asks again. What was answered 200 has to hold.
   */
  const askedUntilDone = async (ask: () => Promise<{ status: number }>) => {
    for (let tries = 0; tries < 5; tries += 1) {
      const { status } = await ask();
      if (status !== 503) return status === 200;
    }
    return false;
  };
  // An open's delete of the private copy, sent before the lock was lost, is the one write nothing refuses: see below.
  const pairsAt = (place: Place) => PAIRS.filter(({ first }) => place !== "a write to a space" || first !== openCard);
  const PLACES: readonly Place[] = [
    "before a write",
    "a write to the repo",
    "a write to a space",
    "a write to our own stores",
  ];

  describe.each(PLACES)("the first one stopped at %s", (place) => {
    test.each(pairsAt(place))(
      "$name",
      async ({ begin, first, second, most }) => {
        const wrong: string[] = [];
        for (let run = 2; run < 80; run += 1) {
          // Each stop twice: what was stopped goes on before the worker has finished the second ask, and after.
          const [at, finished] = [Math.floor(run / 2), run % 2 === 1];
          const w = await begin();
          const stop = w.gate.stopAt(place, at);
          const stopped = first(w).catch(() => undefined);
          if (!(await Promise.race([stop.reached.then(() => true), stopped.then(() => false)]))) break;
          await w.cutLock();
          const done = await askedUntilDone(() => second(w));
          if (finished) await settle(w);
          stop.resume();
          await stopped;
          const check = async (when: string) => {
            for (const index of [false, true]) {
              if (index) await w.index();
              for (const each of beyond(await w.everyone(), most)) wrong.push(`${at}, ${finished}, ${when}: ${each}`);
            }
            if (!(await texts(w)).includes(SECRET)) wrong.push(`${at}, ${finished}, ${when}: the card is gone`);
          };
          if (!done) wrong.push(`${at}: the second ask was refused`);
          await check("at once");
          await settle(w);
          await check("later");
        }
        expect(wrong).toEqual([]);
      },
      120_000,
    );
  });

  test.each([
    { name: "a card", close: closeCard, open: openCard, most: onlyOther },
    { name: "a page", close: closePage, open: openPage, most: nobody },
  ])("a publish still on its way never lands once the worker has finished closing $name", async (each) => {
    const w = await closedBy(each.close)();
    const stop = w.gate.stopAt("a write to the repo", 1);
    const opening = each.open(w).catch(() => undefined);
    await stop.reached;
    await w.cutLock();
    // Nothing is public by now, and the close's own write to the repo fails: the worker is left to make it.
    w.open.setDown(true);
    expect((await each.close(w)).body.unfinished).toBe("moving");
    w.open.setDown(false);
    await settle(w);
    expect(await unfinished(w)).toEqual([]);
    stop.resume();
    await opening;
    await w.index();
    expect(await w.everyone()).toEqual(each.most);
    await settle(w);
    expect(await w.everyone()).toEqual(each.most);
    expect(await texts(w)).toContain(SECRET);
  });

  /** An opening whose commit to the repo is on its way, after the member gave it up. */
  const lateOpening = async (w: World) => {
    const stop = w.gate.stopAt("a write to the repo", 1);
    const opening = openCard(w).catch(() => undefined);
    await stop.reached;
    await w.cutLock();
    return async () => (stop.resume(), await opening);
  };

  test.each([
    { name: "that was closed here before", begin: closedBy(closeCard) },
    {
      name: "another app put in the space",
      begin: () =>
        world([
          { rkey: SECRET, text: SECRET, level: "only-me" },
          { rkey: OTHER, text: OTHER },
        ]),
    },
  ])("an opening still on its way never lands once a card $name was given to friends", async ({ begin }) => {
    const w = await begin();
    const land = await lateOpening(w);
    expect((await setCard(w, "friends")).status).toBe(200);
    await settle(w);
    await land();
    await w.index();
    expect(await w.everyone()).toEqual(toFriends);
    await settle(w);
    expect(await w.everyone()).toEqual(toFriends);
    expect(await unfinished(w)).toEqual([]);
  });

  test("while the repo cannot be written, a card with an opening on its way is not given to friends, and stays hidden", async () => {
    const w = await world([
      { rkey: SECRET, text: SECRET, level: "only-me" },
      { rkey: OTHER, text: OTHER },
    ]);
    const land = await lateOpening(w);
    w.open.setDown(true);
    expect((await setCard(w, "friends")).status).toBe(503);
    w.open.setDown(false);
    await land();
    await w.index();
    expect(await w.everyone()).toEqual(onlyOther);
    expect((await setCard(w, "friends")).status).toBe(200);
    await settle(w);
    expect(await w.everyone()).toEqual(toFriends);
  });

  test("an opening still on its way never brings back a card deleted since", async () => {
    const w = await closedBy(closeCard)();
    const documents = [{ rkey: SECRET, cid: (await secretOf(w))?.cid, delete: true }];
    const land = await lateOpening(w);
    expect((await w.ask("/me/page/documents", "PATCH", { documents })).body.deleted).toHaveLength(1);
    await settle(w);
    await land();
    await w.index();
    expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(false);
    expect(await w.everyone()).toEqual(onlyOther);
  });

  test("a card with an opening on its way is not said to be deleted while the repo cannot be written", async () => {
    const w = await closedBy(closeCard)();
    const documents = [{ rkey: SECRET, cid: (await secretOf(w))?.cid, delete: true }];
    const land = await lateOpening(w);
    w.open.setDown(true);
    const { body } = await w.ask("/me/page/documents", "PATCH", { documents });
    expect(body).toMatchObject({ deleted: [], undeleted: [{ rkey: SECRET, again: true }], stopped: "pds_unreachable" });
    await w.finish();
    w.open.setDown(false);
    await land();
    await w.index();
    expect(await w.everyone()).toEqual(onlyOther);
    await settle(w);
    expect(await w.everyone()).toEqual(onlyOther);
    expect(await texts(w)).toEqual([OTHER]);
  });

  test("an opening still on its way never brings back a picture deleted since", async () => {
    const w = await closedBy(closeCard)();
    const land = await lateOpening(w);
    const gone = await w.ask(`/me/pictures/${BLOB.ref.$link}?records=pic`, "DELETE");
    // Told so, and the page job has not looked yet.
    expect(gone.status).toBe(204);
    await land();
    await w.index();
    expect(await w.open.pictures()).toEqual([]);
    expect(await w.pictures("visitor")).toBe(false);
  });

  test("a new card whose save got no answer never lands once the page job has looked", async () => {
    const w = await world([{ rkey: OTHER, text: OTHER }]);
    const stop = w.gate.stopAt("a write to the repo", 1);
    const document = { rkey: "", cid: "", key: "3n3pfgfshrz2d", text: SECRET, audience: "public" };
    const saving = w.ask("/me/page/documents", "PATCH", { documents: [document] }).catch(() => undefined);
    await stop.reached;
    await w.cutLock();
    await settle(w);
    stop.resume();
    await saving;
    await w.index();
    expect(await w.everyone()).toEqual(onlyOther);
  });

  test("what was public before the last closing stays hidden once the card is open again", async () => {
    const w = await world([
      { rkey: SECRET, text: "old words" },
      { rkey: OTHER, text: OTHER },
    ]);
    const old = w.open.events();
    expect((await closeCard(w)).status).toBe(200);
    for (let pass = 0; pass < 3; pass += 1) await w.finish();
    const cid = (await secretOf(w))?.cid;
    const documents = [{ rkey: SECRET, cid, audience: "public", text: "new words" }];
    expect((await w.ask("/me/page/documents", "PATCH", { documents })).body.saved).toHaveLength(1);
    expect((await openCard(w)).status).toBe(200);
    // The index heard of nothing since.
    await w.index(old);
    expect(await w.seen("visitor")).toEqual([OTHER]);
    await w.index();
    expect(await w.seen("visitor")).toEqual(["new words", OTHER]);
    expect(await unfinished(w)).toEqual([]);
  });

  /** An open stopped with its delete of the private copy sent, and the lock gone to a close. */
  const lateDelete = async () => {
    const w = await halfClosed();
    const stop = w.gate.stopAt("a write to a space", 1);
    const opening = openCard(w).catch(() => undefined);
    await stop.reached;
    await w.cutLock();
    return { w, land: async () => (stop.resume(), await opening) };
  };

  test("a late delete of the private copy that lands during the close is made good", async () => {
    const { w, land } = await lateDelete();
    const publicDelete = w.gate.stopAt("a write to the repo", 1);
    const closing = closeCard(w);
    await publicDelete.reached;
    await land();
    publicDelete.resume();
    expect((await closing).status).toBe(200);
    await settle(w);
    expect((await texts(w)).toSorted()).toEqual([OTHER, SECRET]);
    expect(await unfinished(w)).toEqual([]);
    expect(await w.everyone()).toEqual(onlyOther);
    expect((await secretOf(w))?.visibility).toBe("only-me");
  });

  test("a private copy another app changed and took off the page during the close is kept, and the member asked", async () => {
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER },
    ]);
    const publicDelete = w.gate.stopAt("a write to the repo", 1);
    const closing = closeCard(w);
    await publicDelete.reached;
    const [page, card] = [`${PAGE_COLLECTION}/self`, `${CARD_COLLECTION}/${SECRET}`];
    const NEWER = { $type: "sh.unset.md.defs#document", text: "newer words" };
    w.closed.put(card, { ...w.closed.records.get(card), content: NEWER });
    w.closed.put(page, { ...w.closed.records.get(page), cards: [] });
    publicDelete.resume();
    await closing;
    await settle(w);
    expect(w.closed.records.get(card)?.content).toEqual(NEWER);
    expect(await secretOf(w)).toMatchObject({ text: "newer words", unfinished: "conflict" });
    expect(await w.everyone()).toEqual(onlyOther);
    expect((await closeCard(w)).status).toBe(200);
    await settle(w);
    expect(await unfinished(w)).toEqual([]);
    expect((await texts(w)).toSorted()).toEqual(["newer words", OTHER]);
  });

  test("a late delete of the private copy that lands after the close leaves the card where it is", async () => {
    const { w, land } = await lateDelete();
    expect((await closeCard(w)).status).toBe(200);
    await land();
    expect((await texts(w)).toSorted()).toEqual([OTHER, SECRET]);
    expect(w.closed.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(true);
    expect((await secretOf(w))?.visibility).toBe("only-me");
    expect(await w.everyone()).toEqual(onlyOther);
    await settle(w);
    expect(await unfinished(w)).toEqual([]);
  });

  test("a late save of a private card does not go over the one the member made since", async () => {
    const w = await world([
      { rkey: SECRET, text: SECRET, level: "only-me" },
      { rkey: OTHER, text: OTHER },
    ]);
    const cid = (await secretOf(w))?.cid;
    const save = (text: string) =>
      w
        .ask("/me/page/documents", "PATCH", { documents: [{ rkey: SECRET, cid, audience: "public", text }] })
        .catch(() => undefined);
    const stop = w.gate.stopAt("a write to a space", 1);
    const late = save("older words");
    await stop.reached;
    await w.cutLock();
    expect((await save("newer words"))?.status).toBe(200);
    stop.resume();
    await late;
    expect((await texts(w)).toSorted()).toEqual(["newer words", OTHER]);
  });
});

describe("when a member closes their page while the worker syncs it", () => {
  test.each(["the worker", "the member"])(
    "%s began first: the page is closed to everyone else at the end",
    async (first) => {
      const levels = memoryLevels();
      const w = await world([{ rkey: OTHER, text: OTHER }], levels);
      const may = (viewer: Did | null) =>
        levels.authorizer.may(principalOf(viewer === null ? null : { did: viewer }), "read", ownProfile(w.owner));
      expect(await may(null)).toBe("allow");

      // The first is stopped with its write to the authorizer still to make: it has read the page by then.
      const member = () => setPage(w, "only-me");
      const worker = async () => ({ status: (await w.finish()) === "done" ? 200 : 503 });
      const [before, after] = first === "the worker" ? [worker, member] : [member, worker];
      const stop = w.gate.stopAt("a write to our own stores", first === "the worker" ? 1 : 2);
      const one = before();
      await stop.reached;
      const other = after();
      // Without the page's lock the other one would be through by now.
      await Promise.race([w.lockWanted(), other]);
      stop.resume();
      // The member's choice holds before its turn comes. A worker under way then stops, and its next try finds the rest.
      expect((await one).status).toBe(first === "the worker" ? 503 : 200);
      expect((await other).status).toBe(200);
      if (first === "the worker") expect((await worker()).status).toBe(200);

      expect(await may(null)).toBe("deny");
      expect(await may(VIEWERS.stranger)).toBe("deny");
      expect(await may(w.owner)).toBe("allow");
      await w.index();
      for (const viewer of ["visitor", "stranger", "friend"] as const) expect(await w.seen(viewer)).toEqual([]);
    },
  );
});

describe("a picture deleted while the member's PDS is away", () => {
  const FILE = BLOB.ref.$link;
  const cardsAt = (level?: string): readonly Card[] => [
    { rkey: SECRET, text: SECRET, picture: true, ...(level === undefined ? {} : { level }) },
    { rkey: OTHER, text: OTHER },
  ];
  const remove = (w: World) => w.ask(`/me/pictures/${FILE}?records=pic`, "DELETE");
  const whileAway = async (w: World) => {
    w.gate.setAway(true);
    const answer = await remove(w);
    w.gate.setAway(false);
    return answer;
  };
  const records = (w: World) =>
    [w.open, w.closed].flatMap((store) =>
      [...store.records.keys()].filter((path) => path.startsWith(IMAGE_COLLECTION)),
    );
  const deleting = async (w: World) =>
    ((await w.ask("/me/pictures")).body.data as { file: string; deleting?: string }[]).map((each) => each.deleting);
  /** The card holds nothing but the picture, so it goes with it. */
  const without = [OTHER];
  const HOLDERS = [
    ["everyone", undefined, "visitor"],
    ["friends", "friends", "friend"],
    ["signed-in people", "signed-in", "stranger"],
  ] as const;

  test.each(HOLDERS)("leaves the cards for %s at once, and is deleted once it is back", async (_who, level, viewer) => {
    const w = await world(cardsAt(level));
    expect(await w.seen(viewer)).toEqual([OTHER, SECRET]);
    expect(await w.pictures(viewer)).toBe(true);
    expect(await whileAway(w)).toEqual({ status: 202, body: { again: true, reason: "pds_unreachable" } });
    expect(await w.seen(viewer)).toEqual(without);
    expect(await w.pictures(viewer)).toBe(false);
    expect(await deleting(w)).toEqual(["again"]);
    await w.finish();
    expect(records(w)).toEqual([]);
    // Also for a reader whose index has not heard of it.
    expect(await w.seen(viewer)).toEqual(without);
    await settle(w);
    expect(await w.seen(viewer)).toEqual(without);
    expect(await deleting(w)).toEqual([]);
    expect((await remove(w)).status).toBe(204);
  });

  test.each(HOLDERS)(
    "stays off the cards for %s when the deletion is refused, until the member deletes it again or shows it again",
    async (_who, level, viewer) => {
      for (const choice of ["again", "show"]) {
        const w = await world(cardsAt(level));
        const store = level === undefined ? w.open : w.closed;
        store.refuseDeletes(true);
        await whileAway(w);
        await settle(w);
        expect(await deleting(w)).toEqual(["asks"]);
        expect(await w.seen(viewer)).toEqual(without);
        expect(await w.pictures(viewer)).toBe(false);
        store.refuseDeletes(false);
        await settle(w);
        expect(records(w)).toHaveLength(1);
        if (choice === "again") {
          expect((await remove(w)).status).toBe(204);
          expect(records(w)).toEqual([]);
          expect(await w.seen(viewer)).toEqual(without);
        } else {
          expect((await w.ask(`/me/pictures/${FILE}/keep`, "POST")).status).toBe(204);
          await settle(w);
          expect(await w.seen(viewer)).toEqual([OTHER, SECRET]);
          expect(await w.pictures(viewer)).toBe(true);
        }
        expect((await w.recorded()).filter(([, , state]) => state !== "finished")).toEqual([]);
      }
    },
  );

  test("goes, or is asked about, whichever write fails, and is never shown again meanwhile", async () => {
    for (const fault of FAULTS) {
      for (let at = 1; at < 40; at += 1) {
        const w = await world(cardsAt());
        w.gate.plan(at, fault);
        const answer = await remove(w).catch(() => undefined);
        const hit = w.gate.hit();
        w.gate.clear();
        // A write before the hold is on record leaves everything as it was, and the member hears of it.
        const recorded = (await w.recorded()).some(([card]) => card?.startsWith("/picture/"));
        if (recorded) {
          expect([fault, at, await w.seen("visitor")]).toEqual([fault, at, without]);
          await settle(w);
          expect([fault, at, records(w)]).toEqual([fault, at, []]);
        } else expect([fault, at, answer?.status === 204]).toEqual([fault, at, false]);
        if (!hit) break;
      }
    }
  }, 60_000);

  test("is asked about when the answer to the worker's own try says nothing and it is still there", async () => {
    const w = await world(cardsAt());
    w.open.answerUnreadably(true);
    expect(await remove(w)).toMatchObject({ status: 202, body: { again: true } });
    await w.finish();
    expect(await deleting(w)).toEqual(["asks"]);
    expect(await w.seen("visitor")).toEqual(without);
    w.open.answerUnreadably(false);
    expect((await remove(w)).status).toBe(204);
    expect(records(w)).toEqual([]);
  });

  test("is hidden in a store the member's page did not name, once the PDS has told of it", async () => {
    const w = await world(cardsAt("friends"));
    // The same file under another key in the public repo, where another app put it on a card.
    w.open.put(`${IMAGE_COLLECTION}/twin`, { ...w.closed.records.get(`${IMAGE_COLLECTION}/pic`) });
    const image = {
      uri: `at://${w.owner}/${IMAGE_COLLECTION}/twin`,
      cid: await w.open.cid(`${IMAGE_COLLECTION}/twin`),
    };
    w.open.put(`${CARD_COLLECTION}/${OTHER}`, {
      $type: CARD_COLLECTION,
      content: { $type: "sh.unset.card.pictures", images: [{ image, alt: OTHER }] },
    });
    await w.index();
    expect(await w.seen("visitor")).toEqual([OTHER]);
    w.open.refuseDeletes(true);
    expect(await remove(w)).toMatchObject({ status: 202, body: { again: false } });
    expect(await w.seen("visitor")).toEqual([]);
  });

  test("stays off a card that moves to the other store meanwhile", async () => {
    const w = await world(cardsAt("friends"));
    w.closed.refuseDeletes(true);
    await remove(w);
    w.closed.refuseDeletes(false);
    expect((await setCard(w, "public")).status).toBe(200);
    await w.index();
    expect(await w.seen("visitor")).toEqual(without);
    expect(await w.pictures("visitor")).toBe(false);
  });

  test("leaves the rest of a card that holds more, and the whole card when its text cannot be changed", async () => {
    const w = await world(cardsAt());
    const cid = await w.open.cid(`${IMAGE_COLLECTION}/pic`);
    const uri = `at://${w.owner}/${IMAGE_COLLECTION}/pic`;
    const write = async (text: string) => {
      w.open.put(`${CARD_COLLECTION}/${OTHER}`, {
        $type: CARD_COLLECTION,
        content: { $type: "sh.unset.md.defs#document", text, images: [{ image: { uri, cid }, alt: "" }] },
      });
      await w.index();
    };
    await write(`before ![](${uri}) after`);
    await whileAway(w);
    expect(await w.seen("visitor")).toEqual(["before  after"]);
    await write(`before ![x][y]\n\n[y]: ${uri}`);
    expect(await w.seen("visitor")).toEqual([]);
    await w.finish();
    expect(await deleting(w)).toEqual(["asks"]);
    expect(await remove(w)).toEqual({ status: 202, body: { again: false, reason: "card_kept" } });
    expect(await w.seen("visitor")).toEqual([]);
  });

  test("is no longer anyone's avatar, and the generated one is back once it is deleted", async () => {
    const w = await world(cardsAt());
    const profile = `${PROFILE_COLLECTION}/self`;
    w.open.put(profile, { ...w.open.records.get(profile), avatar: BLOB });
    await w.index();
    const shown = async () => ({
      profile: ((await w.askAs("visitor", `/users/${w.owner}/profile`)).body as { avatar?: string }).avatar,
      file: (await w.askAs("visitor", `/users/${w.owner}/avatar?cid=${FILE}`)).status,
      any: (await w.askAs("visitor", `/users/${w.owner}/avatar`)).status,
    });
    expect(await shown()).toEqual({ profile: FILE, file: 200, any: 200 });
    await whileAway(w);
    expect(await shown()).toEqual({ profile: undefined, file: 404, any: 404 });
    await settle(w);
    expect(w.open.records.get(profile)).not.toHaveProperty("avatar");
    expect(records(w)).toEqual([]);
  });

  test("records nothing when neither the caller nor the PDS says which records it has", async () => {
    const w = await world(cardsAt());
    w.gate.setAway(true);
    expect((await w.ask(`/me/pictures/${FILE}`, "DELETE")).status).toBe(503);
    w.gate.setAway(false);
    expect((await w.recorded()).filter(([card]) => card?.startsWith("/picture/"))).toEqual([]);
    expect((await w.ask(`/me/pictures/${FILE}/keep`, "POST")).status).toBe(404);
    expect((await w.ask(`/me/pictures/${FILE}`, "DELETE")).status).toBe(204);
    expect(await w.seen("visitor")).toEqual(without);
  });

  describe("and is the avatar", () => {
    const profile = `${PROFILE_COLLECTION}/self`;
    const withPicture = async () => {
      const w = await world(cardsAt());
      w.open.put(profile, { ...w.open.records.get(profile), avatar: BLOB });
      await w.index();
      return w;
    };

    test("a picture chosen while the old one is being deleted stays the avatar", async () => {
      const w = await withPicture();
      w.during("the profile record", async () => {
        w.open.put(profile, { ...w.open.records.get(profile), avatar: OTHER_BLOB });
      });
      expect((await remove(w)).status).toBe(204);
      expect(w.open.records.get(profile)).toMatchObject({ avatar: OTHER_BLOB });
    });

    test.each([`?cid=${FILE}`, ""])(
      "its file (%s) is not given once it is deleted while it was read",
      async (query) => {
        const w = await withPicture();
        const file = () => w.askAs("visitor", `/users/${w.owner}/avatar${query}`);
        expect((await file()).status).toBe(200);
        w.during("the avatar's file", () => whileAway(w));
        expect((await file()).status).toBe(404);
        const done = await withPicture();
        done.during("the avatar's file", () => remove(done));
        expect((await done.askAs("visitor", `/users/${done.owner}/avatar${query}`)).status).toBe(404);
      },
    );

    test.each([
      ["hidden", 404],
      ["no answer", 503],
    ] as const)("its file is not given when the account is %s by the time it was read", async (now, status) => {
      const w = await withPicture();
      w.during("the avatar's file", async () => w.stand(now));
      expect((await w.askAs("visitor", `/users/${w.owner}/avatar`)).status).toBe(status);
    });
  });

  test.each(HOLDERS)("does not hide another picture put under its key later, from %s", async (_who, level, viewer) => {
    for (const when of ["once it is deleted", "before the deletion is done"]) {
      const w = await world(cardsAt(level));
      const store = level === undefined ? w.open : w.closed;
      const key = `${IMAGE_COLLECTION}/pic`;
      const old = { ...store.records.get(key) };
      const replace = async () => {
        store.put(key, { ...old, image: OTHER_BLOB });
        const image = { uri: `at://${w.owner}/${key}`, cid: await store.cid(key) };
        store.put(`${CARD_COLLECTION}/${SECRET}`, {
          $type: CARD_COLLECTION,
          content: { $type: "sh.unset.card.pictures", images: [{ image, alt: SECRET }] },
        });
      };
      await whileAway(w);
      if (when === "before the deletion is done") {
        await replace();
        // Held under that key whatever it is by now, until the PDS has told.
        await w.index();
        expect([when, await w.seen(viewer)]).toEqual([when, without]);
      }
      await w.finish();
      if (when === "once it is deleted") {
        expect([when, await w.seen(viewer)]).toEqual([when, without]);
        await replace();
      }
      await settle(w);
      // What another app writes for an audience reaches it with the next change the member makes here.
      if (level === "friends") expect((await setCard(w, level)).status).toBe(200);
      expect([when, await w.seen(viewer)]).toEqual([when, [OTHER, SECRET]]);
      expect([when, await w.pictures(viewer)]).toEqual([when, true]);
    }
  });

  test.each([HOLDERS[1], HOLDERS[2]])(
    "stays off the cards for %s when the member's spaces are put back to before that",
    async (_who, level, viewer) => {
      for (const named of ["named by the member's page", "found by the PDS alone"]) {
        const w = await world(cardsAt(level));
        const stores = [w.closed, ...Object.values(w.spaces)];
        const before = stores.map((store) => structuredClone([...store.records]));
        const back = () => {
          for (const [place, store] of stores.entries())
            for (const [path, record] of before[place] ?? []) store.put(path, record);
        };
        expect(await w.seen(viewer)).toEqual([OTHER, SECRET]);
        if (named.startsWith("named")) await whileAway(w);
        else expect((await w.ask(`/me/pictures/${FILE}`, "DELETE")).status).toBe(204);
        await w.finish();
        await settle(w);
        expect([named, records(w), await deleting(w)]).toEqual([named, [], []]);
        back();
        expect([named, await w.seen(viewer), await w.pictures(viewer)]).toEqual([named, without, false]);
        // Nor once the copies are made again from the card that is back.
        expect((await setCard(w, level)).status).toBe(200);
        await settle(w);
        expect([named, await w.seen(viewer), await w.pictures(viewer)]).toEqual([named, without, false]);
      }
    },
  );

  test("stays off its old card when another app replaced it and the index hears of that late", async () => {
    const w = await world(cardsAt());
    const key = `${IMAGE_COLLECTION}/pic`;
    await whileAway(w);
    w.open.put(key, { ...w.open.records.get(key), image: OTHER_BLOB });
    const image = { uri: `at://${w.owner}/${key}`, cid: await w.open.cid(key) };
    w.open.put(`${CARD_COLLECTION}/${SECRET}`, {
      $type: CARD_COLLECTION,
      content: { $type: "sh.unset.card.pictures", images: [{ image, alt: "new words" }] },
    });
    // The deletion is over, and the index still has the card as it was before all this.
    for (let pass = 0; pass < 3; pass += 1) await w.finish();
    expect(await deleting(w)).toEqual([undefined]);
    expect(await w.seen("visitor")).toEqual(without);
    await w.index();
    expect(await w.seen("visitor")).toEqual(["new words", OTHER]);
    expect(await w.pictures("visitor")).toBe(true);
  });

  test("is in no copy for an audience while it is still to be deleted, and back when it is shown again", async () => {
    const w = await world([...cardsAt("friends"), { rkey: "third", text: "third", level: "friends" }]);
    const key = `${IMAGE_COLLECTION}/pic`;
    const image = { uri: `at://${w.owner}/${key}`, cid: await w.closed.cid(key) };
    const write = (rkey: string, text: string) =>
      w.closed.put(`${CARD_COLLECTION}/${rkey}`, {
        $type: CARD_COLLECTION,
        content: { $type: "sh.unset.md.defs#document", text, images: [{ image, alt: "" }] },
      });
    write(SECRET, "words");
    const copies = () => JSON.stringify([...w.spaces.friends.records]);
    w.closed.refuseDeletes(true);
    expect((await remove(w)).status).toBe(202);
    await w.finish();
    expect(copies()).toContain("words");
    expect(copies()).toContain("third");
    expect(copies()).not.toContain(image.uri);
    // One whose text names it in a form that is not removed is left out as a whole.
    write("third", `third ![x][y]\n\n[y]: ${image.uri}`);
    expect((await remove(w)).status).toBe(202);
    expect(copies()).toContain("words");
    expect(copies()).not.toContain("third");
    expect(copies()).not.toContain(image.uri);
    expect((await w.ask(`/me/pictures/${FILE}/keep`, "POST")).status).toBe(204);
    expect(copies()).toContain("third");
    expect(copies()).toContain(image.uri);
  });
});

describe("a card shown again while its deletion waits", () => {
  test("is not called saved while the member's PDS is away, as the worker still deletes it", async () => {
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER },
    ]);
    const cid = (await secretOf(w))?.cid;
    w.gate.setAway(true);
    await w.ask("/me/page/documents", "PATCH", { documents: [{ rkey: SECRET, cid, delete: true }] });
    expect((await setCard(w, null, undefined, cid)).status).toBe(503);
    expect((await setCard(w, "public", undefined, cid)).status).toBe(503);
    w.gate.setAway(false);
    // Asked again once it can be done, it is shown, and nothing deletes it.
    expect((await setCard(w, null, undefined, cid)).status).toBe(200);
    await settle(w);
    expect(await w.seen("visitor")).toEqual([OTHER, SECRET]);
  });
});

describe("the member's own list while a card is between its two places", () => {
  const CARDS: readonly Card[] = [
    { rkey: SECRET, text: SECRET },
    { rkey: OTHER, text: OTHER, level: "only-me" },
  ];
  const PAGE = `${PAGE_COLLECTION}/self`;
  /** The card's record and its page entry leave `from` once `to` has both, as a move writes them. */
  const move = (rkey: string, from: Store, to: Store) => {
    const entriesOf = (store: Store) => (store.records.get(PAGE)?.cards ?? []) as { uri: string }[];
    const mine = (entry: { uri: string }) => entry.uri.endsWith(`/${rkey}`);
    const path = `${CARD_COLLECTION}/${rkey}`;
    const record = from.records.get(path);
    if (record === undefined) throw new Error("no card to move");
    to.records.set(path, record);
    to.put(PAGE, {
      ...to.records.get(PAGE),
      $type: PAGE_COLLECTION,
      cards: [...entriesOf(to), ...entriesOf(from).filter(mine)],
    });
    from.records.delete(path);
    from.put(PAGE, { ...from.records.get(PAGE), cards: entriesOf(from).filter((entry) => !mine(entry)) });
  };
  const read = async (w: World) => {
    const { status, body } = await w.ask("/me/page/documents");
    return { status, code: body.code, cards: (body.cards as Shown[] | undefined)?.map((card) => card.rkey).toSorted() };
  };
  const BOTH = [OTHER, SECRET];

  test.each([
    ["to the public repo", OTHER, "closed", "open"],
    ["to the member's space", SECRET, "open", "closed"],
  ] as const)("has a card that moves %s while the list is read", async (_where, rkey, from, to) => {
    const w = await world(CARDS);
    // Just after the page it moves to is read, and before the card is looked for where it was.
    w[to].afterNextPage(() => move(rkey, w[from], w[to]));
    expect(await read(w)).toEqual({ status: 200, code: undefined, cards: BOTH });
    expect(w[to].records.has(`${CARD_COLLECTION}/${rkey}`)).toBe(true);
  });

  test("has every card when another one moves during each read", async () => {
    const w = await world([...CARDS, { rkey: "third", text: "third", level: "only-me" }]);
    w.open.afterNextPage(() => {
      move(OTHER, w.closed, w.open);
      w.open.afterNextPage(() => move("third", w.closed, w.open));
    });
    expect(await read(w)).toEqual({ status: 200, code: undefined, cards: [...BOTH, "third"] });
  });

  test("leaves out a card that was deleted while the list was read", async () => {
    const w = await world(CARDS);
    w.open.afterNextPage(() => {
      w.closed.records.delete(`${CARD_COLLECTION}/${OTHER}`);
      w.closed.put(PAGE, { ...w.closed.records.get(PAGE), cards: [] });
    });
    expect(await read(w)).toEqual({ status: 200, code: undefined, cards: [SECRET] });
  });

  test("is refused as busy while the space changes at every read, and given once it rests", async () => {
    const w = await world(CARDS);
    const change = () => {
      w.closed.put(PAGE, { ...w.closed.records.get(PAGE) });
      w.open.afterNextPage(change);
    };
    w.open.afterNextPage(change);
    expect(await read(w)).toEqual({ status: 503, code: "busy", cards: undefined });
    w.open.afterNextPage(() => undefined);
    expect(await read(w)).toEqual({ status: 200, code: undefined, cards: BOTH });
  });

  test("is refused, not given without them, when the sign-in may not read the member's private cards", async () => {
    const w = await world(CARDS);
    w.closed.withoutPermission();
    expect(await read(w)).toEqual({ status: 403, code: "scope_missing", cards: undefined });
  });

  test("leaves out a card its page names that is in neither place", async () => {
    const w = await world(CARDS);
    w.open.records.delete(`${CARD_COLLECTION}/${SECRET}`);
    expect(await read(w)).toEqual({ status: 200, code: undefined, cards: [OTHER] });
  });

  test("is refused as busy, never given short, when every read misses another card on the move", async () => {
    const moving = Array.from({ length: 8 }, (_, at) => `moving${at}`);
    const w = await world([...CARDS, ...moving.map((rkey) => ({ rkey, text: rkey, level: "only-me" }))]);
    let reads = 0;
    const next = () => {
      const rkey = moving[reads];
      reads += 1;
      if (rkey === undefined) return;
      move(rkey, w.closed, w.open);
      w.open.afterNextPage(next);
    };
    w.open.afterNextPage(next);
    expect(await read(w)).toEqual({ status: 503, code: "busy", cards: undefined });
    expect(reads).toBeLessThan(moving.length);
    w.open.afterNextPage(() => undefined);
    expect(await read(w)).toEqual({ status: 200, code: undefined, cards: [...moving, ...BOTH] });
  });

  test.each([
    ["to the public repo", OTHER, "closed", "open"],
    ["to the member's space", SECRET, "open", "closed"],
  ] as const)(
    "the member's view of their own page has a card that moves %s meanwhile",
    async (_where, rkey, from, to) => {
      const view = async (w: World) => {
        const { status, body } = await w.ask(`/users/${w.owner}/profile`);
        return { status, cards: (body.cards as Shown[]).map(textOf).toSorted(), leftOut: body.leftOut };
      };
      const w = await world(CARDS);
      await w.index();
      expect(await view(w)).toEqual({ status: 200, cards: BOTH, leftOut: undefined });
      w[to].afterNextPage(() => move(rkey, w[from], w[to]));
      // The index hears of the move only later, and is not asked.
      for (const _again of [1, 2]) expect(await view(w)).toEqual({ status: 200, cards: BOTH, leftOut: undefined });
      expect(w[to].records.has(`${CARD_COLLECTION}/${rkey}`)).toBe(true);
    },
  );

  /** Every row of our own database, as one text for each table. */
  const rows = async () => {
    const tables = (await pool`SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
      WHERE schemaname IN ('app', 'appview') AND has_table_privilege(format('%I.%I', schemaname, tablename), 'SELECT')
      ORDER BY 1`) as { name: string }[];
    const texts = await Promise.all(
      tables.map(
        async ({ name }) =>
          [name, (await pool.unsafe(`SELECT t::text FROM ${name} t ORDER BY 1`)) as unknown[]] as const,
      ),
    );
    return Object.fromEntries(texts) as Record<string, unknown[]>;
  };

  test("a view that misses the moving card is not kept: nothing is written, and the next one has it", async () => {
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER, level: "signed-in" },
    ]);
    await w.index();
    const before = await rows();
    expect(before["appview.record"]?.length).toBeGreaterThan(0);
    const path = `${CARD_COLLECTION}/${OTHER}`;
    const record = w.closed.records.get(path);
    if (record === undefined) throw new Error("no card to move");
    // Gone from its place when this one view looks for it, and there again for the next.
    w.closed.beforeNextRead(CARD_COLLECTION, async () => w.closed.records.delete(path));
    expect(await w.seen("stranger")).toEqual([SECRET]);
    expect(await rows()).toEqual(before);
    w.closed.records.set(path, record);
    expect(await w.seen("stranger")).toEqual(BOTH);
    expect(await w.seen("visitor")).toEqual([SECRET]);
    expect(await rows()).toEqual(before);
  });

  test("a save made from a list without the card neither removes nor changes it", async () => {
    for (const level of [undefined, "only-me"]) {
      const w = await world([
        { rkey: SECRET, text: SECRET, ...(level === undefined ? {} : { level }) },
        { rkey: OTHER, text: OTHER },
      ]);
      const before = await secretOf(w);
      const other = (await w.own()).cards.find((card) => card.rkey === OTHER);
      const saved = await w.ask("/me/page/documents", "PATCH", {
        documents: [
          { rkey: OTHER, cid: other?.cid, text: "new words", audience: "public", layout: { x: 0, y: 0, w: 2, h: 2 } },
          {
            rkey: "",
            cid: "",
            key: "3jzfcijpj2z2k",
            text: "new card",
            audience: "public",
            layout: { x: 0, y: 4, w: 2, h: 2 },
          },
        ],
      });
      expect(saved.body).toMatchObject({ saved: [{ rkey: OTHER }, {}], conflicts: [], refused: [], unsaved: [] });
      expect(await secretOf(w)).toEqual(before as Shown);
      expect((await texts(w)).toSorted()).toEqual(["new card", "new words", SECRET]);
    }
  });
});

describe("a card whose own level another app changes while the page job moves it", () => {
  const PAGE = `${PAGE_COLLECTION}/self`;
  const uriOf = (w: World, rkey: string) => `at://${w.owner}/${CARD_COLLECTION}/${rkey}`;
  /** The page in `store`, listing `keys`, those in `kept` for the member alone. */
  const list = (w: World, store: Store, keys: readonly string[], kept: readonly string[], more: object = {}) =>
    store.put(PAGE, {
      $type: PAGE_COLLECTION,
      createdAt: NOW,
      ...more,
      cards: keys.map((rkey) => ({ uri: uriOf(w, rkey), ...(kept.includes(rkey) ? { visibility: "only-me" } : {}) })),
    });
  const levelIn = (store: Store, w: World, rkey: string) =>
    (store.records.get(PAGE)?.cards as { uri: string; visibility?: string }[]).find(({ uri }) => uri === uriOf(w, rkey))
      ?.visibility;

  test("a private card that followed its open page stays private once it is for the member alone", async () => {
    const w = await world([{ rkey: SECRET, text: SECRET, level: "friends" }]);
    list(w, w.closed, [SECRET], []);
    w.closed.afterNextPage(() => list(w, w.closed, [SECRET], [SECRET]));
    await settle(w);
    expect(JSON.stringify([...w.open.records])).not.toContain(SECRET);
    expect(levelIn(w.closed, w, SECRET)).toBe("only-me");
    expect((await w.everyone()).friend).toEqual([]);
  });

  test("one that nobody changed is still opened with its page", async () => {
    const w = await world([{ rkey: SECRET, text: SECRET, level: "friends" }]);
    list(w, w.closed, [SECRET], []);
    await settle(w);
    expect((await w.everyone()).visitor).toEqual([SECRET]);
  });

  test.each([
    [1, "friends"],
    [3, "friends"],
    [1, "only-me"],
    [3, "only-me"],
  ])(
    "a card that leaves with its closed page, one of %i on a page for %s, keeps the level it has by then",
    async (count, visibility) => {
      const keys = [SECRET, OTHER, "third"].slice(0, count);
      const w = await world(keys.map((rkey) => ({ rkey, text: rkey })));
      const closedPage = { visibility };
      list(w, w.open, keys, [], closedPage);
      w.closed.afterNextPage(() => list(w, w.open, keys, [SECRET], closedPage));
      await settle(w);
      expect(levelIn(w.closed, w, SECRET)).toBe("only-me");
      expect((await w.everyone()).friend).toEqual(visibility === "friends" ? keys.slice(1).toSorted() : []);
      expect((await setPage(w, "public")).status).toBe(200);
      await settle(w);
      expect((await w.everyone()).friend).toEqual(keys.slice(1).toSorted());
      expect(levelIn(w.closed, w, SECRET)).toBe("only-me");
    },
  );

  test.each([1, 3])("a move tried again, of %i, keeps it too", async (count) => {
    const keys = [SECRET, OTHER, "third"].slice(0, count);
    const w = await world(keys.map((rkey) => ({ rkey, text: rkey })));
    w.closed.setDown(true);
    expect((await setPage(w, "only-me")).body).toMatchObject({ unfinished: "moving" });
    w.closed.setDown(false);
    list(w, w.open, keys, [SECRET], { visibility: "only-me" });
    await settle(w);
    await setPage(w, "public");
    await settle(w);
    expect((await w.everyone()).friend).toEqual(keys.slice(1).toSorted());
    expect(levelIn(w.closed, w, SECRET)).toBe("only-me");
  });
});

describe("a card whose own level another app changes on the member's private page, its public copy not gone yet", () => {
  test("keeps it when its move is tried again", async () => {
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER },
    ]);
    w.open.setDown(true);
    expect((await setCard(w, "friends")).body).toMatchObject({ unfinished: "moving" });
    w.open.setDown(false);
    const path = `${PAGE_COLLECTION}/self`;
    const uri = `at://${w.owner}/${CARD_COLLECTION}/${SECRET}`;
    w.closed.put(path, { ...w.closed.records.get(path), cards: [{ uri, visibility: "only-me" }] });
    await settle(w);
    expect((await secretOf(w))?.visibility).toBe("only-me");
    expect(await w.everyone()).toEqual(onlyOther);
    expect(await unfinished(w)).toEqual([]);
  });
});

describe("when the member's page is not there", () => {
  const PAGE = `${PAGE_COLLECTION}/self`;
  const NEW = {
    rkey: "",
    cid: "",
    key: "3jzfcijpj2z2k",
    audience: "public",
    text: "new words",
    layout: { x: 0, y: 4, w: 2, h: 2 },
  };
  const save = (w: World, documents: readonly object[], more: object = {}) =>
    w.ask("/me/page/documents", "PATCH", { documents, ...more });
  const inRepo = (w: World) => JSON.stringify([...w.open.records]);
  /** Without the fence, which copying the page to its readers ends whether or not a save went through. */
  const inSpace = (w: World) =>
    JSON.stringify([...w.closed.records].filter(([path]) => !path.startsWith("sh.unset.fence/")));
  /** Another app deletes the page's own record; the member's space keeps what it had. */
  const deletePage = (w: World) => w.open.records.delete(PAGE);
  /** Someone who has saved a profile and nothing else. */
  const newcomer = async () => {
    const w = await world([]);
    for (const store of [w.open, w.closed]) store.records.delete(PAGE);
    await w.index();
    return w;
  };

  test("a save from an editor that had one is a conflict, and writes nothing to either store", async () => {
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER, level: "only-me" },
    ]);
    const own = (await w.own()).cards.find((card) => card.rkey === OTHER);
    deletePage(w);
    const before = [inRepo(w), inSpace(w)];
    const { status, body } = await save(w, [NEW, { rkey: OTHER, cid: own?.cid, audience: "public", text: "changed" }]);
    expect(status).toBe(200);
    expect(body).toMatchObject({ saved: [], refused: [], unsaved: [], conflicts: [{ index: 0 }, { index: 1 }] });
    expect([inRepo(w), inSpace(w)]).toEqual(before);
  });

  test("the member can still delete a private card", async () => {
    const w = await world([{ rkey: OTHER, text: OTHER, level: "only-me" }]);
    const own = (await w.own()).cards.find((card) => card.rkey === OTHER);
    deletePage(w);
    const { body } = await save(w, [NEW, { rkey: OTHER, cid: own?.cid, delete: true }]);
    expect(body).toMatchObject({ saved: [], deleted: [{ rkey: OTHER, index: 1 }], conflicts: [{ index: 0 }] });
    expect(w.closed.records.has(`${CARD_COLLECTION}/${OTHER}`)).toBe(false);
    expect(inRepo(w)).not.toContain("new words");
  });

  test("a newcomer is told so, and their first save makes one that others find", async () => {
    const w = await newcomer();
    expect((await w.ask("/me/page/documents")).body).toEqual({ cards: [], noPage: true });
    const { body } = await save(w, [NEW], { firstPage: true });
    expect(body).toMatchObject({ saved: [{ index: 0 }], conflicts: [] });
    await w.index();
    expect((await w.everyone()).visitor).toEqual(["new words"]);
    expect((await w.ask("/me/page/documents")).body).not.toHaveProperty("noPage");
  });

  test("a first save sent once more after its card was deleted does not make the card again", async () => {
    const w = await newcomer();
    const first = { ...NEW, key: "3jzfcijpj2z2k" };
    const { body } = await save(w, [first], { firstPage: true });
    const [made] = body.saved as { rkey: string; cid: string }[];
    const gone = await save(w, [{ rkey: made?.rkey, cid: made?.cid, delete: true }]);
    expect(gone.body.deleted).toHaveLength(1);
    expect((await save(w, [first], { firstPage: true })).body).toMatchObject({ saved: [], conflicts: [{ index: 0 }] });
    expect(inRepo(w)).not.toContain("new words");
  });

  test.each([
    { name: "their space still has a page", close: async (_w: World) => undefined },
    {
      name: "a change to who sees it is not finished",
      close: async (w: World) => {
        w.open.setDown(true);
        await setPage(w, "friends");
        w.open.setDown(false);
        w.closed.records.delete(PAGE);
      },
    },
  ])("it is no first page while $name", async ({ close }) => {
    const w = await world([]);
    await close(w);
    deletePage(w);
    expect((await w.ask("/me/page/documents")).body).not.toHaveProperty("noPage");
    expect((await save(w, [NEW], { firstPage: true })).body).toMatchObject({ saved: [], conflicts: [{ index: 0 }] });
    expect(inRepo(w)).not.toContain("new words");
  });

  test("a new card saved again after its deletion was done is not made again, in either store", async () => {
    for (const level of ["public", "only-me"]) {
      const w = await world([]);
      await setPage(w, level);
      await settle(w);
      const card = { ...NEW, key: "3jzfcijpj2z2k" };
      const [made] = (await save(w, [card])).body.saved as { rkey: string; cid: string }[];
      expect((await save(w, [{ rkey: made?.rkey, cid: made?.cid, delete: true }])).body.deleted).toHaveLength(1);
      const again = async () => (await save(w, [card])).body;
      expect(await again()).toMatchObject({ saved: [], conflicts: [{ index: 0 }] });
      await settle(w);
      expect(await again()).toMatchObject({ saved: [], conflicts: [{ index: 0 }] });
      expect(await texts(w)).toEqual([]);
      expect((await save(w, [{ ...card, key: "3jzfcijpj2z2m" }])).body.saved).toHaveLength(1);
    }
  });

  describe("a deleted card's key, asked again who sees it", () => {
    const card = { ...NEW, key: "3jzfcijpj2z2k" };
    const show = (w: World, cid: string | undefined) =>
      w.ask(`/me/page/cards/${card.key}/visibility`, "PUT", { cid, visibility: "only-me" });
    const deleted = async () => {
      const w = await world([]);
      const [made] = (await save(w, [card])).body.saved as { rkey: string; cid: string }[];
      await save(w, [{ rkey: made?.rkey, cid: made?.cid, delete: true }]);
      await settle(w);
      return { w, cid: made?.cid };
    };

    test.each([true, false])("stays deleted, with their PDS away: %p", async (away) => {
      const { w, cid } = await deleted();
      w.gate.setAway(away);
      const answer = await show(w, cid);
      w.gate.setAway(false);
      expect(answer.status).toBe(away ? 503 : 404);
      expect(answer.body).not.toHaveProperty("unfinished");
      await settle(w);
      expect((await save(w, [card])).body).toMatchObject({ saved: [], conflicts: [{ index: 0 }] });
      expect(await texts(w)).toEqual([]);
    });

    test("closes a card another app has put there since", async () => {
      const { w } = await deleted();
      const path = `${CARD_COLLECTION}/${card.key}`;
      w.open.put(path, { $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text: "back" } });
      const page = w.open.records.get(PAGE);
      w.open.put(PAGE, { ...page, cards: [{ uri: `at://${w.owner}/${path}` }] });
      await w.index();
      expect((await w.everyone()).visitor).toEqual(["back"]);
      expect((await show(w, await w.open.cid(path))).status).toBe(200);
      expect((await w.everyone()).visitor).toEqual([]);
      await settle(w);
      expect(w.open.records.has(path)).toBe(false);
      expect(w.closed.records.has(path)).toBe(true);
    });
  });

  test("without a page or a profile what an unanswered save holds up says so, and choosing who sees the page ends it", async () => {
    const NEAR = "near";
    const w = await world([
      { rkey: SECRET, text: SECRET },
      { rkey: OTHER, text: OTHER },
      { rkey: NEAR, text: "for friends", level: "friends" },
    ]);
    const cids = new Map((await w.own()).cards.map((card) => [card.rkey, card.cid]));
    w.open.setDown(true);
    await save(w, [{ rkey: OTHER, cid: cids.get(OTHER), audience: "public", text: "never landed" }]);
    w.open.setDown(false);
    // Another app deletes both, and the head is where the save was sent to.
    for (const path of [PAGE, `${PROFILE_COLLECTION}/self`]) w.open.records.delete(path);
    await w.index();
    const removed = await save(w, [{ rkey: OTHER, cid: cids.get(OTHER), delete: true }]);
    expect(removed.body).toMatchObject({ deleted: [], stopped: "page_gone" });
    const closed = await w.ask(`/me/page/cards/${NEAR}/visibility`, "PUT", {
      cid: cids.get(NEAR),
      visibility: "only-me",
    });
    expect([closed.status, closed.body.code]).toEqual([409, "page_gone"]);
    await settle(w);
    // No page or profile is made for it, and without a profile they are nobody's member to anyone else.
    const asVisitor = async () => (await w.askAs("visitor", `/users/${w.owner}/profile`)).status;
    for (const path of [PAGE, `${PROFILE_COLLECTION}/self`]) expect(w.open.records.has(path)).toBe(false);
    expect(await asVisitor()).toBe(404);
    expect((await w.recorded()).some(([, , state]) => state === "moving")).toBe(true);
    expect((await setPage(w, "public")).status).toBe(200);
    await settle(w);
    expect((await w.recorded()).filter(([, , state]) => state === "moving" || state === "settling")).toEqual([]);
    expect(w.open.records.has(`${CARD_COLLECTION}/${OTHER}`)).toBe(false);
    expect(await asVisitor()).toBe(404);
  });

  test("the page job makes no page for a change to one that has gone, and leaves it to the member", async () => {
    const w = await world([]);
    w.gate.setAway(true);
    await setPage(w, "friends");
    w.gate.setAway(false);
    for (const store of [w.open, w.closed]) store.records.delete(PAGE);
    expect(await w.recorded()).toContainEqual(["", "friends", "moving"]);
    const [head, profile] = [await headOf(w), w.open.records.get(`${PROFILE_COLLECTION}/self`)];
    await settle(w);
    // So a page for more people, sent before the change, is refused.
    expect(await headOf(w)).not.toBe(head);
    expect(w.open.records.get(`${PROFILE_COLLECTION}/self`)).toEqual(profile);
    expect(w.open.records.has(PAGE)).toBe(false);
    expect(await w.recorded()).toContainEqual(["", "friends", "conflict"]);
    // Nothing is left for the job to try.
    expect(await w.look()).toBe(false);
    expect((await w.ask("/me/page/documents")).body).toEqual({ cards: [], pageGone: true });
    await lateSaveIsRefused(w);
  });
  test.each(["the PDS does not answer", "the PDS refuses the page"])(
    "a newcomer's first choice, when %s, is never followed by a page for everyone",
    async (how) => {
      const w = await newcomer();
      const cut = (now: boolean) => (how === "the PDS does not answer" ? w.gate.setAway(now) : w.open.setDown(now));
      expect((await w.ask("/me/page/documents")).body).toEqual({ cards: [], noPage: true });
      cut(true);
      await setPage(w, "only-me");
      cut(false);
      await settle(w);
      // The editor from before the choice makes the first page, and names no level.
      const first = await save(w, [NEW], { firstPage: true });
      await settle(w);
      expect(inRepo(w)).not.toContain("new words");
      expect((await w.everyone()).visitor).toEqual([]);
      expect(first.body).toMatchObject({ saved: [], conflicts: [{ index: 0 }] });
      expect((await w.own()).page).toMatchObject({ visibility: "only-me", unfinished: "conflict" });
      // Chosen again, the page is made at that level, and takes the words.
      expect((await setPage(w, "only-me")).status).toBe(200);
      await settle(w);
      expect((await save(w, [NEW])).body.saved).toHaveLength(1);
      expect(w.open.records.get(PAGE)?.visibility).toBe("only-me");
      expect((await w.everyone()).visitor).toEqual([]);
      expect(await texts(w)).toEqual(["new words"]);
    },
  );

  test.each([
    { left: "a page in their space", level: "only-me" },
    { left: "a page in their space", level: "public" },
    { left: "a change that did not finish", level: "only-me" },
    { left: "a change that did not finish", level: "public" },
  ])("with $left the editor is told, and choosing $level makes a page it can save to", async ({ left, level }) => {
    const w = await world([]);
    if (left !== "a page in their space") {
      w.open.setDown(true);
      await setPage(w, "friends");
      w.open.setDown(false);
      w.closed.records.delete(PAGE);
    }
    expect((await w.ask("/me/page/documents")).body).not.toHaveProperty("pageGone");
    deletePage(w);
    expect((await w.ask("/me/page/documents")).body).toMatchObject({ pageGone: true });
    expect((await setPage(w, level)).status).toBe(200);
    await settle(w);
    expect((await w.ask("/me/page/documents")).body).not.toHaveProperty("pageGone");
    expect((await save(w, [NEW])).body.saved).toHaveLength(1);
    expect(inRepo(w).includes("new words")).toBe(level === "public");
    expect(await texts(w)).toEqual(["new words"]);
  });

  test.each([
    { name: "there is no page", change: deletePage },
    {
      name: "the page names no level",
      change: (w: World) => w.open.put(PAGE, { $type: PAGE_COLLECTION, createdAt: NOW, cards: [] }),
    },
  ])("a private card stays private while $name, whoever asks for its page's level", async ({ change }) => {
    // By the member, and by the page job for a card its page had taken in.
    for (const by of ["member", "job"] as const) {
      const w = await world([{ rkey: SECRET, text: SECRET, level: "only-me" }]);
      change(w);
      if (by === "member") await setCard(w, null);
      else {
        const ask = { card: SECRET, level: "only-me", ownLevel: null, withPage: true, sourceCid: null } as const;
        await createPageNarrowings(pool).begin(w.owner, ask);
      }
      await w.finish();
      expect({ by, open: inRepo(w).includes(SECRET) }).toEqual({ by, open: false });
      expect(w.closed.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(true);
    }
  });

  const LATE = "a save from before";
  /** What an editor from before sends now makes no card and no page. */
  const lateSaveIsRefused = async (w: World) => {
    expect(w.open.records.has(PAGE)).toBe(false);
    expect((await save(w, [{ ...NEW, text: LATE }])).body).toMatchObject({ saved: [], conflicts: [{ index: 0 }] });
    expect(inRepo(w)).not.toContain(LATE);
  };
  const headOf = async (w: World) => {
    const head = await w.open.repo.latestCommit(w.owner);
    return head.ok ? head.cid : undefined;
  };

  test("closing a private card again moves the repo's head and makes no page there", async () => {
    const w = await world([{ rkey: SECRET, text: SECRET, level: "friends" }]);
    deletePage(w);
    const [head, profile] = [await headOf(w), w.open.records.get(`${PROFILE_COLLECTION}/self`)];
    expect((await setCard(w, "only-me")).status).toBe(200);
    expect(await headOf(w)).not.toBe(head);
    expect(w.open.records.get(`${PROFILE_COLLECTION}/self`)).toEqual(profile);
    await settle(w);
    await lateSaveIsRefused(w);
  });

  test("nor does one of a member without a profile", async () => {
    const w = await world([{ rkey: SECRET, text: SECRET, level: "friends" }]);
    deletePage(w);
    w.open.records.delete(`${PROFILE_COLLECTION}/self`);
    expect((await setCard(w, "only-me")).status).toBe(200);
    expect(w.open.records.size).toBe(0);
    await lateSaveIsRefused(w);
  });

  test.each(["closing it", "deleting it"])("%s takes a card's public copy away and makes no page", async (how) => {
    const w = await world([{ rkey: SECRET, text: SECRET, level: "only-me" }]);
    const card = w.closed.records.get(`${CARD_COLLECTION}/${SECRET}`) as Record<string, unknown>;
    w.open.put(`${CARD_COLLECTION}/${SECRET}`, structuredClone(card));
    deletePage(w);
    const cid = await w.closed.cid(`${CARD_COLLECTION}/${SECRET}`);
    const change = { card: SECRET, level: "only-me", ownLevel: "only-me", withPage: false, sourceCid: cid } as const;
    await createPageNarrowings(pool).begin(w.owner, change);
    if (how === "closing it") await setCard(w, "only-me", undefined, cid);
    else await save(w, [{ rkey: SECRET, cid, delete: true }]);
    await settle(w);
    expect(w.open.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(false);
    expect(w.closed.records.has(`${CARD_COLLECTION}/${SECRET}`)).toBe(how === "closing it");
    await lateSaveIsRefused(w);
  });

  test.each([
    { name: "a place", what: { place: true, layout: { x: 0, y: 2, w: 2, h: 2 } } },
    { name: "a surface", what: { restyle: true, surface: "outlined" } },
  ])("$name for a private card is a conflict, and the space stays as it was", async ({ what }) => {
    const w = await world([{ rkey: OTHER, text: OTHER, level: "only-me" }]);
    const cid = await w.closed.cid(`${CARD_COLLECTION}/${OTHER}`);
    deletePage(w);
    const before = inSpace(w);
    expect((await save(w, [{ rkey: OTHER, cid, ...what }])).body).toMatchObject({
      saved: [],
      conflicts: [{ rkey: OTHER, index: 0 }],
    });
    expect(inSpace(w)).toBe(before);
  });

  test.each([
    { named: undefined, listed: true, opens: false },
    { named: undefined, listed: false, opens: false },
    { named: "friends", listed: true, opens: false },
    { named: "public", listed: true, opens: true },
  ])("the private one of two versions, chosen on a page that names $named (listed: $listed)", async (row) => {
    const w = await world([{ rkey: SECRET, text: "what everyone read" }]);
    const uri = `at://${w.owner}/${CARD_COLLECTION}/${SECRET}`;
    const page = { $type: PAGE_COLLECTION, createdAt: NOW };
    w.closed.put(`${CARD_COLLECTION}/${SECRET}`, {
      $type: CARD_COLLECTION,
      content: { $type: "sh.unset.md.defs#document", text: "for me alone" },
    });
    w.closed.put(PAGE, { ...page, cards: row.listed ? [{ uri }] : [] });
    const narrowings = createPageNarrowings(pool);
    const ask = { card: SECRET, level: "only-me", ownLevel: null, withPage: false, sourceCid: null } as const;
    await narrowings.update(w.owner, await narrowings.begin(w.owner, ask), { state: "conflict" });
    w.open.put(PAGE, { ...page, cards: [{ uri }], ...(row.named === undefined ? {} : { visibility: row.named }) });
    const chosen = await setCard(w, null, true, await w.closed.cid(`${CARD_COLLECTION}/${SECRET}`));
    expect(chosen.status).toBe(200);
    await settle(w);
    expect(inRepo(w).includes("for me alone")).toBe(row.opens);
    expect((await w.everyone()).visitor).toEqual(row.opens ? ["for me alone"] : []);
    // Its page was not closed with it, nor given a level nobody chose.
    expect(w.open.records.get(PAGE)?.visibility).toBe(row.named);
    if (!row.opens) expect(JSON.stringify([...w.closed.records])).toContain("for me alone");
  });
});

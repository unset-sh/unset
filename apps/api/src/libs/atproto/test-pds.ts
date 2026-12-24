// Test support: members' PDS over HTTP, for processes that share one. In memory, it answers what the page's adapters ask
// and takes or refuses a batch as a whole, as the PDS does; with SPACES_PDS set, the same tests run against a real one
// (accounts.check.ts). A gate in front of either cuts, delays or loses answers.
import { spaceAnswer } from "./test-space-rules.ts";
import { TokenRefreshError } from "@atproto/oauth-client";
import { createHash } from "node:crypto";
import { recordCid } from "@unset-sh/lexicons";
import type { Did } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { keptLoopbackFetch } from "../egress/test-loopback.ts";
import { createPdsCall } from "./pds/pds-call.ts";
import type { PdsCall } from "./pds/repo-record.ts";

export type PdsMember = { readonly did: Did; readonly bearer: string };
type Json = Record<string, unknown>;
type Write = { readonly $type: string; readonly collection: string; readonly rkey: string; readonly value?: unknown };

/** One repo or space: its records by path, and a head that moves with every batch. */
class Shelf {
  readonly records = new Map<string, unknown>();
  head = 0;
  /** The highest head there was: what follows a repo that was put back is later than that, as a TID is. */
  most = 0;
  next() {
    this.most = Math.max(this.head, this.most) + 1;
    this.head = this.most;
  }
  get rev() {
    // A TID has no 0, 1, 8 or 9.
    const digits = String(this.head).padStart(9, "0");
    return `3n3p${digits.replaceAll(/\d/g, (digit) => "234567abcd"[Number(digit)] ?? "")}`;
  }
}

/** The calls that carry a file, which can be larger than any other. */
const isFile = (method: string) => method.endsWith(".getBlob") || method === "com.atproto.repo.uploadBlob";

/** The CID a PDS gives a file: CIDv1, raw, SHA-256, in base32 (https://atproto.com/specs/data-model). */
function fileCid(bytes: Uint8Array): string {
  const all = [1, 0x55, 0x12, 32, ...createHash("sha256").update(bytes).digest()];
  const bits = all.map((byte) => byte.toString(2).padStart(8, "0")).join("");
  const letters = bits.match(/.{1,5}/g) ?? [];
  return `b${letters.map((five) => "abcdefghijklmnopqrstuvwxyz234567"[Number.parseInt(five.padEnd(5, "0"), 2)]).join("")}`;
}

const refused = (error: string, status = 400) => Response.json({ error, message: error }, { status });

/** Members made so far, in any PDS: each is another person. */
let made = 0;

function memoryPds() {
  const shelves = new Map<string, Shelf>();
  /** Every file sent here. A shelf has those its records name, as the PDS has it. */
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const fileOn = (on: Shelf | undefined, cid: string) => {
    const file = files.get(cid);
    const named = [...(on?.records.values() ?? [])].some((record) => JSON.stringify(record).includes(`"${cid}"`));
    return file === undefined || !named ? refused("BlobNotFound") : new Response(file);
  };
  const shelf = (at: string) => {
    const found = shelves.get(at) ?? new Shelf();
    shelves.set(at, found);
    return found;
  };
  const get = async (on: Shelf | undefined, base: string, query: URLSearchParams) => {
    const path = `${query.get("collection")}/${query.get("rkey")}`;
    if (on?.records.has(path) !== true) return refused("RecordNotFound");
    const value = on.records.get(path);
    return Response.json({ uri: `${base}/${path}`, cid: await recordCid(value), value });
  };
  const list = async (on: Shelf | undefined, base: string, query: URLSearchParams) => {
    const under = `${query.get("collection")}/`;
    const found = [...(on?.records ?? [])].filter(([path]) => path.startsWith(under));
    const records = found.map(async ([path, value]) => ({
      uri: `${base}/${path}`,
      rkey: path.slice(under.length),
      cid: await recordCid(value as Json),
      value,
    }));
    return Response.json({ records: await Promise.all(records) });
  };
  const apply = async (on: Shelf, base: string, writes: readonly Write[]) => {
    const there = new Set(on.records.keys());
    for (const { $type, collection, rkey } of writes) {
      const [path, creates] = [`${collection}/${rkey}`, $type.endsWith("#create")];
      if (there.has(path) === creates) return refused(creates ? "RecordAlreadyExists" : "RecordNotFound");
      if ($type.endsWith("#delete")) there.delete(path);
      else there.add(path);
    }
    on.next();
    const results: Json[] = [];
    for (const { $type, collection, rkey, value } of writes) {
      const path = `${collection}/${rkey}`;
      if ($type.endsWith("#delete")) on.records.delete(path);
      else on.records.set(path, value);
      const kind = $type.replace(/#(\w+)$/, "#$1Result");
      results.push(
        $type.endsWith("#delete")
          ? { $type: kind }
          : { $type: kind, uri: `${base}/${path}`, cid: await recordCid(value) },
      );
    }
    return Response.json({ results });
  };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    // Its callers keep their connections: one it closed for being idle could take the next request with it.
    idleTimeout: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      const query = url.searchParams;
      const did =
        request.headers.get("authorization")?.slice("Bearer ".length) || (query.get("repo") ?? query.get("did") ?? "");
      const sent = request.method === "POST" ? new Uint8Array(await request.arrayBuffer()) : undefined;
      if (url.pathname === "/xrpc/com.atproto.repo.uploadBlob" && sent !== undefined) {
        const cid = fileCid(sent);
        files.set(cid, sent);
        const mimeType = request.headers.get("content-type");
        return Response.json({ blob: { $type: "blob", ref: { $link: cid }, mimeType, size: sent.length } });
      }
      const body = sent === undefined ? {} : (JSON.parse(new TextDecoder().decode(sent)) as Json);
      const space = query.get("space") ?? (body.space as string | undefined) ?? "";
      const repo = `at://${did}`;
      switch (url.pathname.slice("/xrpc/".length)) {
        case "com.atproto.sync.getLatestCommit": {
          const { head, rev } = shelf(repo);
          return Response.json({ cid: await recordCid({ head }), rev });
        }
        case "com.atproto.sync.getBlob":
          return fileOn(shelves.get(repo), query.get("cid") ?? "");
        case "com.atproto.space.getBlob":
          return fileOn(shelves.get(space), query.get("cid") ?? "");
        case "com.atproto.sync.getRepoStatus":
          return Response.json({ did: query.get("did"), active: true });
        case "com.atproto.repo.getRecord":
          return get(shelf(repo), repo, query);
        case "com.atproto.repo.listRecords":
          return list(shelf(repo), repo, query);
        case "com.atproto.repo.putRecord": {
          const [on, path] = [shelf(repo), `${String(body.collection)}/${String(body.rkey)}`];
          const stored = on.records.has(path) ? await recordCid(on.records.get(path)) : null;
          if (body.swapRecord !== undefined && body.swapRecord !== stored) return refused("InvalidSwap");
          const cid = await recordCid(body.record);
          // As a PDS (@atproto/pds 0.6.0, putRecord.js): the same version again is no commit.
          if (cid !== stored) {
            on.records.set(path, body.record);
            on.next();
          }
          return Response.json({ uri: `${repo}/${path}`, cid });
        }
        case "com.atproto.repo.applyWrites":
          if (body.swapCommit !== (await recordCid({ head: shelf(repo).head }))) return refused("InvalidSwap");
          return apply(shelf(repo), repo, body.writes as Write[]);
        case "com.atproto.space.listSpaces": {
          const wanted = `at:space/${did}/${query.get("spaceType")}/`;
          const spaces = [...shelves.keys()].filter((at) => at.startsWith(wanted)).map((at) => ({ space: at }));
          return Response.json({ spaces });
        }
        case "com.atproto.space.createSpace": {
          const at = `at:space/${did}/${String(body.spaceType)}/self`;
          shelf(at);
          return Response.json({ space: at });
        }
        case "com.atproto.space.getSpace":
          return spaceAnswer(space);
        case "com.atproto.space.getLatestCommit":
          // A space nobody has written to yet has no repo of its member's.
          return shelf(space).head === 0
            ? refused("RepoNotFound")
            : Response.json({ commit: { rev: shelf(space).rev } });
        case "com.atproto.space.getRecord":
          return get(shelves.get(space), space, query);
        case "com.atproto.space.listRecords":
          return list(shelves.get(space), space, query);
        case "com.atproto.space.applyWrites":
          return apply(shelf(space), space, body.writes as Write[]);
        default:
          return refused("MethodNotImplemented", 501);
      }
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    newMember: (): Promise<PdsMember> => {
      const did = `did:plc:${"page".padEnd(22, "a")}${"abcdefghijklmnopqrstuvwxyz"[Math.floor(made / 26)]}${"abcdefghijklmnopqrstuvwxyz"[made++ % 26]}`;
      return Promise.resolve({ did: did as Did, bearer: `Bearer ${did}` });
    },
    stop: () => server.stop(true),
    /** Remembers the public repo of `did` as it is; the answer puts it back to that. */
    keep: (did: Did) => {
      const on = shelf(`at://${did}`);
      const [records, head] = [new Map(on.records), on.head];
      return () => {
        on.records.clear();
        for (const [path, value] of records) on.records.set(path, value);
        on.head = head;
      };
    },
  };
}

const notReal = (_did: Did): (() => void) => {
  throw new Error("a real PDS is not put back here");
};

async function realPds(url: string) {
  const { newAccount } = await import("./accounts.check.ts");
  return { url, newMember: async (): Promise<PdsMember> => newAccount(), stop: () => undefined, keep: notReal };
}

/** What happens to one request: it waits before it arrives, or its answer does after. */
type Hold = {
  readonly when: "before" | "after";
  readonly what: string;
  readonly lost: boolean;
  reached: () => void;
  go: Promise<void>;
};

export async function startTestPds() {
  const real = process.env.SPACES_PDS;
  const pds = real === undefined ? memoryPds() : await realPds(real);
  let hold: Hold | undefined;
  let down = false;
  const refusals = new Map<string, { readonly of: string; readonly answer: () => Response }>();
  const calls: string[] = [];
  const batches: { readonly type: string; readonly status: number }[] = [];
  const gate = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    // A held answer outlives the default idle time.
    idleTimeout: 0,
    fetch: async (request) => {
      if (down) return refused("InternalServerError", 503);
      const url = new URL(request.url);
      const method = url.pathname.slice("/xrpc/".length);
      const sent = request.method === "POST" ? await request.bytes() : undefined;
      const body = sent === undefined || isFile(method) ? undefined : new TextDecoder().decode(sent);
      const headers = {
        "content-type": (isFile(method) ? request.headers.get("content-type") : null) ?? "application/json",
        authorization: request.headers.get("authorization") ?? "",
      };
      const forward = () =>
        keptLoopbackFetch(`${pds.url}${url.pathname}${url.search}`, {
          method: request.method,
          headers,
          ...(sent === undefined ? {} : { body: sent }),
        });
      calls.push(method);
      const refusal = refusals.get(method);
      if (refusal !== undefined && url.search.includes(refusal.of)) return refusal.answer();
      const isBatch = method.endsWith(".applyWrites");
      const type = /sh\.unset\.space\.\w+/.exec(isBatch ? (body ?? "") : "")?.[0] ?? "repo";
      const here = hold?.what === (isBatch ? type : method) ? hold : undefined;
      if (here !== undefined) hold = undefined;
      if (here?.when === "before") {
        here.reached();
        await here.go;
      }
      const answer = await forward();
      if (isBatch) batches.push({ type, status: answer.status });
      if (here?.when === "after") {
        here.reached();
        await here.go;
        if (here.lost) return refused("UpstreamFailure", 502);
      }
      return answer;
    },
  });
  return {
    url: `http://127.0.0.1:${gate.port}`,
    newMember: pds.newMember,
    keep: pds.keep,
    /** Every batch that reached the PDS, and how it was answered. */
    batches,
    setDown: (now: boolean) => {
      down = now;
    },
    /** Every method that was called, in order. */
    calls,
    /** Refuses each call of `method` whose query has `of` with this error before it reaches the PDS, until `allow`. */
    refuse: (method: string, error: string, status = 400, of = "") =>
      void refusals.set(method, { of, answer: () => refused(error, status) }),
    /** Answers each call of `method` with what `made` gives, in place of the PDS, until `allow`. */
    answer: (method: string, made: () => Response) => void refusals.set(method, { of: "", answer: made }),
    allow: (method: string) => void refusals.delete(method),
    /**
     * Holds the next batch to a space, or the next call of a method, that `what` names: before it reaches the PDS, or
     * once it has landed there. `lost`: its answer is then a failure of what stands before the PDS.
     */
    holdNext: (when: Hold["when"], what: string, lost = false) => {
      const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      hold = { when, what, lost, reached: reached.resolve, go: go.promise };
      return { reached: reached.promise, release: go.resolve };
    },
    stop: async () => {
      await gate.stop(true);
      await pds.stop();
    },
  };
}
export type TestPds = Awaited<ReturnType<typeof startTestPds>>;

/** The API's own PDS call (pds-call.ts) with members' tokens in place of their OAuth sessions; nobody else has a grant. */
export const callsTo = (
  pds: string,
  members: readonly PdsMember[],
  log: Logger,
  send: typeof keptLoopbackFetch = keptLoopbackFetch,
): PdsCall =>
  createPdsCall({
    client: {
      restore: (did) => {
        const bearer = members.find((member) => member.did === did)?.bearer;
        if (bearer === undefined) return Promise.reject(new TokenRefreshError(did, "no session"));
        const fetchHandler = (path: string, init: RequestInit) =>
          send(`${pds}${path}`, {
            ...init,
            headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: bearer },
          });
        return Promise.resolve(Object.assign({ did }, { fetchHandler }));
      },
    },
    attempt: (use) => use(),
    forgetGrant: () => Promise.resolve(),
    tokenSetRemains: (did) => Promise.resolve(members.some((member) => member.did === did)),
    log,
    callTimeoutMs: 60_000,
  }).pdsCall;

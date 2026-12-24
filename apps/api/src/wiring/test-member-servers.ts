// Members' data servers in memory, answering the calls that follows, blocks, preferences and bookmarks make.
import { spaceAnswer } from "../libs/atproto/test-space-rules.ts";
import { recordCid } from "@unset-sh/lexicons";
import type { Did } from "../shared/identity/index.ts";
import { readPreferences } from "../shared/records/preferences.ts";

type Member = { did: string; read: boolean; write: boolean };
/** Whether a call, by its method and its body, is the one meant. */
export type Sent = (nsid: string, body: string) => boolean;
/** The write that puts a record of `collection` there, or takes it away. */
export const writing =
  (collection: string, how: "put" | "delete"): Sent =>
  (nsid, body) =>
    nsid === `com.atproto.space.${how}Record`
      ? body.includes(`"${collection}"`)
      : nsid === "com.atproto.space.applyWrites" &&
        (JSON.parse(body) as { writes: { $type: string; collection: string }[] }).writes.some(
          (write) => write.collection === collection && write.$type.endsWith("#delete") === (how === "delete"),
        );
/** Members' servers: each space by its address, with its records and its list. The next `hold`ed write waits to arrive. */
export function servers() {
  const spaces = new Map<string, { records: Map<string, unknown>; members: Map<string, Member> }>();
  const published = new Map<string, unknown>();
  /** What each public record that arrived found the member's preference to be. */
  const arrivedUnder: unknown[] = [];
  let held: { is: Sent; answered: boolean; reached: () => void; arrives: Promise<void> } | undefined;
  const answer = async (caller: Did, url: URL, init: RequestInit): Promise<Response> => {
    const sent = [url.pathname.slice("/xrpc/".length), typeof init.body === "string" ? init.body : ""] as const;
    const waits = held?.answered === true && held.is(...sent) ? held : undefined;
    if (waits === undefined) return carryOut(caller, url, init);
    held = undefined;
    const done = await carryOut(caller, url, init);
    waits.reached();
    await waits.arrives;
    return done;
  };
  const carryOut = async (caller: Did, { pathname, searchParams }: URL, init: RequestInit): Promise<Response> => {
    const nsid = pathname.slice("/xrpc/".length);
    const body = (init.body === undefined ? {} : JSON.parse(init.body as string)) as Record<string, unknown>;
    if (held?.is(nsid, typeof init.body === "string" ? init.body : "") === true) {
      const { reached, arrives } = held;
      held = undefined;
      reached();
      await arrives;
    }
    const named = (key: string) => {
      const value = body[key] ?? searchParams.get(key);
      return typeof value === "string" ? value : "";
    };
    const at = named("space");
    const space = spaces.get(at) ?? { records: new Map<string, unknown>(), members: new Map<string, Member>() };
    const collection = named("collection");
    const key = `${collection}/${named("rkey")}`;
    const refused = (error: string) => Response.json({ error, message: error }, { status: 400 });
    switch (nsid) {
      case "com.atproto.space.listSpaces": {
        const uri = `at:space/${caller}/${searchParams.get("spaceType")}/self`;
        return Response.json({ spaces: spaces.has(uri) ? [{ space: uri }] : [] });
      }
      case "com.atproto.space.createSpace": {
        const uri = `at:space/${caller}/${String(body.spaceType)}/self`;
        spaces.set(uri, space);
        return Response.json({ space: uri });
      }
      case "com.atproto.space.getSpace":
        return spaceAnswer(at);
      case "com.atproto.space.getRecord": {
        const value = space.records.get(key);
        return value === undefined ? refused("RecordNotFound") : Response.json({ value, cid: await recordCid(value) });
      }
      case "com.atproto.space.listRecords": {
        const found = [...space.records].filter(([path]) => path.startsWith(`${collection}/`));
        const records = found.map(async ([path, value]) => {
          return {
            collection,
            rkey: path.split("/")[1],
            cid: await recordCid(value),
            value,
          };
        });
        return Response.json({ records: await Promise.all(records) });
      }
      case "com.atproto.space.putRecord":
        space.records.set(key, body.record);
        return Response.json({
          uri: `at://${caller}/${key}`,
          cid: await recordCid(body.record),
        });
      case "com.atproto.space.deleteRecord":
        return space.records.delete(key) ? Response.json({}) : refused("RecordNotFound");
      case "com.atproto.repo.listRecords": {
        const found = [...published].filter(([at]) => at.startsWith(`${caller}/${collection}/`));
        const records = found.map(async ([at, value]) => ({ uri: `at://${at}`, cid: await recordCid(value), value }));
        return Response.json({ records: await Promise.all(records) });
      }
      case "com.atproto.repo.putRecord": {
        const own = spaces.get(`at:space/${caller}/sh.unset.space.private/self`)?.records;
        arrivedUnder.push(readPreferences(own?.get("sh.unset.preferences/self") ?? null).publicFollows);
        published.set(`${caller}/${key}`, body.record);
        return Response.json({ uri: `at://${caller}/${key}`, cid: await recordCid(body.record) });
      }
      case "com.atproto.repo.deleteRecord":
        published.delete(`${caller}/${key}`);
        return Response.json({});
      // Whole or not at all, and refused as @atproto/pds 0.6.0 does (actor-store/space/transactor.js `applyWrites`).
      case "com.atproto.space.applyWrites": {
        const next = new Map(space.records);
        for (const write of body.writes as { $type: string; collection: string; rkey: string; value?: unknown }[]) {
          const path = `${write.collection}/${write.rkey}`;
          const creates = write.$type.endsWith("#create");
          if (creates && next.has(path)) return refused("RecordAlreadyExists");
          if (!creates && !next.has(path)) return refused("RecordNotFound");
          if (write.$type.endsWith("#delete")) next.delete(path);
          else next.set(path, write.value);
        }
        space.records.clear();
        for (const [path, value] of next) space.records.set(path, value);
        return Response.json({ results: [] });
      }
      case "com.atproto.memberspace.listMembers":
        return Response.json({ members: [...space.members.values()] });
      case "com.atproto.memberspace.putMembers":
        for (const member of body.members as Member[]) space.members.set(member.did, member);
        return Response.json({});
      case "com.atproto.memberspace.removeMembers":
        for (const did of body.dids as string[]) space.members.delete(did);
        return Response.json({});
      default:
        return Response.json({});
    }
  };
  return {
    answer,
    published,
    arrivedUnder,
    /** Who the server itself has on `owner`'s list. */
    listOf: (owner: Did, type: string) => [...(spaces.get(`at:space/${owner}/${type}/self`)?.members.keys() ?? [])],
    recordOf: (owner: Did, type: string, path: string) =>
      spaces.get(`at:space/${owner}/${type}/self`)?.records.get(path),
    /** Another app writes `record` into `owner`'s own space. */
    write(owner: Did, type: string, path: string, record: unknown) {
      const space = spaces.get(`at:space/${owner}/${type}/self`);
      if (space === undefined) throw new Error("no such space");
      space.records.set(path, record);
    },
    /**
     * Keeps the next call that `is` one from arriving until `arrive`; it has left its process by then. `answered`: it does
     * arrive, and the answer is kept back instead.
     */
    hold(is: string | Sent, answered = false) {
      const [reached, arrives] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      held = {
        is: typeof is === "string" ? (nsid) => nsid === is : is,
        answered,
        reached: reached.resolve,
        arrives: arrives.promise,
      };
      return { left: reached.promise, arrive: () => arrives.resolve() };
    },
  };
}

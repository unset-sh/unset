// Friendships while the records other apps read (sh.unset.friendship.*) are switched off, as they are for members now:
// what each side is answered, the records that lie on each data server afterwards, and what is sent to another member's.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import type { GraphPorts } from "./graph.ts";
import { A, B, C, createGraph, inboxOf, world } from "./test-world.ts";

const FRIEND_REQUEST = "sh.unset.graph.friendRequest";
const NAMES = new Map<string, string>([
  [A, "A"],
  [B, "B"],
  [C, "C"],
]);
/** `text` with the people in it by their letter. */
const short = (text: string) => [...NAMES].reduce((said, [did, name]) => said.replaceAll(did, name), text);

type Calls = Record<string, (...args: unknown[]) => unknown>;
type Request = { readonly to: string; readonly method: string; readonly args: readonly unknown[] };
/** `port`, with every request made through it kept in `asked`. */
const noted = <T extends object>(to: string, port: T, asked: Request[]): T =>
  new Proxy(port, {
    get: (target, method: string) => {
      const call = (target as Calls)[method];
      if (typeof call !== "function") return call;
      return (...args: unknown[]) => {
        asked.push({ to, method, args });
        return call.apply(target, args);
      };
    },
  });

function people(portable = false) {
  const w = world(true, portable);
  const clock = { at: "2026-12-02T00:00:00Z" };
  const asked: Request[] = [];
  const ports: GraphPorts = {
    ...w.ports,
    now: () => clock.at,
    own: noted("own", w.ports.own, asked),
    foreign: noted("foreign", w.ports.foreign, asked),
    reader: noted("reader", w.ports.reader, asked),
    ...(w.ports.published && { published: noted("published", w.ports.published, asked) }),
  };
  const graph = createGraph(ports);
  /** What lies in `who`'s private space and in their inbox, without the type that each record has to have. */
  const kept = (who: Did) => {
    const records: Record<string, unknown> = {};
    const mine = [...w.own].flatMap(([at, value]) =>
      at.startsWith(`${who} `) ? [[at.split(" ").slice(1), value]] : [],
    );
    const inbox = [...w.spaces].flatMap(([at, value]) => {
      const [space, writer, ...rest] = at.split(" ");
      return space === inboxOf(who) ? [[[...rest, `from ${writer}`], value]] : [];
    });
    for (const [at, value] of [...mine, ...inbox] as [string[], { $type: string }][]) {
      const { $type, ...record } = value;
      expect($type).toBe(at[0] as string);
      const [type, key, from] = [$type.replace("sh.unset.graph.", ""), at[1], at[2]];
      // A notice and what is noted of its delivery have a key that says nothing.
      const name = short(
        [type, ...(type === "notice" || type === "delivery" ? [] : [key]), ...(from ? [from] : [])].join(" "),
      );
      // Without its key, a second one would take the place of the first.
      if (name in records) throw new Error(`there is more than one "${name}" with ${short(who)}`);
      records[name] = JSON.parse(short(JSON.stringify(record)));
    }
    return records;
  };
  /** What `work` sends to other members' data servers. */
  const sentBy = async (work: () => Promise<unknown>) => {
    asked.length = 0;
    await work();
    return asked
      .filter(({ to }) => to === "foreign")
      .map(({ method, args }) => {
        const [from, space, type, key] = args as string[];
        return short(`${from} ${method} ${type}${type === FRIEND_REQUEST ? ` ${key}` : ""} in ${space}`);
      });
  };
  const requests = async (who: Did) => {
    const inbox = await graph.inbox(who);
    if (!inbox.ok) throw new Error(inbox.failure);
    return inbox.value.requests.map(({ did, createdAt }) => [NAMES.get(did), createdAt]);
  };
  /** A request from before requests had an id. */
  const nameless = (from: Did, to: Did, createdAt: string) =>
    w.spaces.set(`${inboxOf(to)} ${from} ${FRIEND_REQUEST} self`, { $type: FRIEND_REQUEST, subject: to, createdAt });
  const at = (time: string) => void (clock.at = `2026-12-02T${time}Z`);
  const friends = () => [A, B].map((who) => [...w.list(who, "sh.unset.space.friends")].map(short));
  const visit = async (...who: Did[]) => {
    for (const did of who) expect((await graph.reconcile(did)).ok).toBe(true);
  };
  const told = () => w.told.map(short);
  return { ...w, graph, asked, kept, sentBy, requests, nameless, at, friends, visit, told };
}

const T = (time: string) => `2026-12-02T${time}Z`;
const REQUEST_TO_B = `A put ${FRIEND_REQUEST} self in at:space/B/sh.unset.space.inbox/self`;
const REQUEST_TO_A = `B put ${FRIEND_REQUEST} self in at:space/A/sh.unset.space.inbox/self`;

async function asking() {
  const w = people();
  w.at("00:01:00");
  const sent = await w.sentBy(async () =>
    expect(await w.graph.ask(A, B, "friend")).toEqual({
      ok: true,
      value: { state: "pending", friendship: "mine:k0" },
    }),
  );
  return { ...w, sent };
}
async function befriended() {
  const w = await asking();
  w.at("00:02:00");
  const accepting = await w.sentBy(async () =>
    expect(await w.graph.answer(B, A, true)).toEqual({ ok: true, value: undefined }),
  );
  return { ...w, accepting };
}
/** Both asked, and neither answered. */
async function crossed() {
  const w = await asking();
  w.at("00:02:00");
  expect(await w.graph.ask(B, A, "friend")).toEqual({ ok: true, value: { state: "pending", friendship: "mine:k1" } });
  return w;
}

describe("friendships while the records other apps read are off", () => {
  test("asking keeps the request with the asker and leaves it in the other's inbox", async () => {
    const w = await asking();
    const request = { subject: "B", requestId: "k0", createdAt: T("00:01:00") };
    const lies = () => {
      expect(w.kept(A)).toEqual({ "friend B": { ...request, state: "pending" } });
      expect(w.kept(B)).toEqual({ "friendRequest self from A": request });
      expect(w.told()).toEqual(["friend_request A -> B"]);
      expect(w.friends()).toEqual([[], []]);
    };
    expect(w.sent).toEqual([REQUEST_TO_B]);
    lies();
    expect(await w.sentBy(() => w.visit(B))).toEqual([]);
    lies();
    expect(await w.requests(B)).toEqual([["A", T("00:01:00")]]);
  });

  test("accepting is noted with the one who accepts, and the asker hears of it by a notice", async () => {
    const w = await befriended();
    const both = { requestId: "k0", peerRequestId: "k0", createdAt: T("00:02:00") };
    const ofB = {
      "friend A": { subject: "A", state: "accepted", ...both },
      "answer friend:A": {
        subject: "A",
        kind: "friend",
        answer: "approved",
        requestId: "k0",
        createdAt: T("00:02:00"),
      },
      delivery: { subject: "A", kind: "friend-notice", createdAt: T("00:02:00") },
      "friendRequest self from A": { subject: "B", requestId: "k0", createdAt: T("00:01:00") },
    };
    const notice = { "notice from B": { subject: "A", kind: "friend-accepted", ...both } };
    expect(w.accepting).toEqual(["B put sh.unset.graph.notice in at:space/A/sh.unset.space.inbox/self"]);
    expect(w.kept(B)).toEqual(ofB);
    expect(w.kept(A)).toMatchObject({ "friend B": { state: "pending" }, ...notice });
    expect(w.friends()).toEqual([[], ["A"]]);
    expect(w.told()).toEqual(["friend_accepted B -> A"]);

    // The asker's visit sends what they still wait for once more, and reads the answer.
    expect(await w.sentBy(() => w.visit(A))).toEqual([REQUEST_TO_B]);
    const ofA = {
      "friend B": { subject: "B", state: "accepted", requestId: "k0", createdAt: T("00:02:00") },
      ...notice,
    };
    expect(w.kept(A)).toEqual(ofA);
    expect(w.friends()).toEqual([["B"], ["A"]]);
    // Then there is nothing left to do.
    expect(await w.sentBy(() => w.visit(B, A))).toEqual([]);
    expect([w.kept(A), w.kept(B)]).toEqual([ofA, ofB]);
    expect(w.told()).toEqual(["friend_accepted B -> A"]);
  });

  test("ending takes the request back, and the other's side ends by a notice that nobody is told of", async () => {
    const w = await befriended();
    await w.visit(A);
    w.at("00:03:00");
    const sent = await w.sentBy(async () =>
      expect(await w.graph.end(A, B, "friend")).toEqual({ ok: true, value: { waiting: false } }),
    );
    expect(sent.toSorted()).toEqual([
      "A put sh.unset.graph.notice in at:space/B/sh.unset.space.inbox/self",
      `A remove ${FRIEND_REQUEST} self in at:space/B/sh.unset.space.inbox/self`,
    ]);
    expect(w.kept(A)).toMatchObject({
      "friend B": { subject: "B", state: "ended", requestId: "k0", createdAt: T("00:03:00") },
      delivery: { subject: "B", kind: "friend-notice", createdAt: T("00:03:00") },
    });
    expect(w.friends()).toEqual([[], ["A"]]);

    expect(await w.sentBy(() => w.visit(B, A))).toEqual([]);
    const ended = { requestId: "k0", peerRequestId: "k0", createdAt: T("00:03:00") };
    expect(w.kept(B)).toMatchObject({
      "friend A": { subject: "A", state: "ended", ...ended },
      "notice from A": { subject: "B", kind: "friend-ended", ...ended },
    });
    expect(w.kept(B)).not.toHaveProperty("friendRequest self from A");
    expect(w.friends()).toEqual([[], []]);
    expect(w.told()).toEqual(["friend_accepted B -> A"]);

    // Asked again, it is another request.
    w.at("00:04:00");
    expect(await w.graph.ask(A, B, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
    const { requestId } = w.kept(A)["friend B"] as { requestId: string };
    expect(requestId).not.toBe("k0");
    expect(w.kept(B)["friendRequest self from A"]).toEqual({ subject: "B", requestId, createdAt: T("00:04:00") });
    expect(w.told()).toEqual(["friend_accepted B -> A", "friend_request A -> B"]);
  });

  test("two requests that crossed make no friendship, and each visit sends the visited member's own again", async () => {
    const w = await crossed();
    const lies = () => {
      const [mine, theirs] = [
        { requestId: "k0", createdAt: T("00:01:00") },
        { requestId: "k1", createdAt: T("00:02:00") },
      ];
      expect(w.kept(A)).toEqual({
        "friend B": { subject: "B", state: "pending", ...mine },
        "friendRequest self from B": { subject: "A", ...theirs },
      });
      expect(w.kept(B)).toEqual({
        "friend A": { subject: "A", state: "pending", ...theirs },
        "friendRequest self from A": { subject: "B", ...mine },
      });
      expect(w.friends()).toEqual([[], []]);
      expect(w.told()).toEqual(["friend_request A -> B", "friend_request B -> A"]);
    };
    lies();
    expect(await w.sentBy(() => w.visit(A))).toEqual([REQUEST_TO_B]);
    expect(await w.sentBy(() => w.visit(B))).toEqual([REQUEST_TO_A]);
    lies();
  });

  test("declining one of two that crossed ends that one alone", async () => {
    const w = await crossed();
    w.at("00:03:00");
    const sent = await w.sentBy(async () =>
      expect(await w.graph.answer(B, A, false)).toEqual({ ok: true, value: undefined }),
    );
    expect(sent).toEqual(["B put sh.unset.graph.notice in at:space/A/sh.unset.space.inbox/self"]);
    const waits = { subject: "A", requestId: "k1", createdAt: T("00:02:00") };
    expect(w.kept(B)).toMatchObject({
      "friend A": { state: "pending", ...waits },
      "answer friend:A": {
        subject: "A",
        kind: "friend",
        answer: "denied",
        requestId: "k0",
        createdAt: T("00:03:00"),
      },
    });
    expect(w.told()).toEqual(["friend_request B -> A"]);

    await w.visit(A);
    expect(w.kept(A)).toEqual({
      "friend B": { subject: "B", state: "ended", requestId: "k0", createdAt: T("00:03:00") },
      "friendRequest self from B": waits,
      "notice from B": {
        subject: "A",
        kind: "friend-declined",
        requestId: "k0",
        peerRequestId: "k0",
        createdAt: T("00:03:00"),
      },
    });
    expect(await w.sentBy(() => w.visit(B))).toEqual([REQUEST_TO_A]);
    expect(await w.requests(A)).toEqual([["B", T("00:02:00")]]);
    expect(await w.requests(B)).toEqual([]);
    expect(w.friends()).toEqual([[], []]);
  });

  test("a request from before requests had an id is listed, and declined without one", async () => {
    const w = people();
    w.nameless(C, B, "2026-12-01T00:00:00Z");
    expect(await w.graph.inbox(B)).toEqual({
      ok: true,
      value: {
        // Named by its version, as it has no id.
        requests: [
          {
            did: C,
            kind: "friend",
            createdAt: "2026-12-01T00:00:00Z",
            request: expect.stringMatching(/^(?!id:)./) as string,
          },
        ],
        notices: [],
      },
    });
    w.at("00:01:00");
    expect(await w.graph.answer(B, C, false)).toEqual({ ok: true, value: undefined });
    const now = { createdAt: T("00:01:00") };
    expect(w.kept(B)).toEqual({
      "friendRequest self from C": { subject: "B", createdAt: "2026-12-01T00:00:00Z" },
      "answer friend:C": { subject: "C", kind: "friend", answer: "denied", ...now },
      delivery: { subject: "C", kind: "friend-notice", ...now },
    });
    expect(w.kept(C)).toEqual({ "notice from B": { subject: "C", kind: "friend-declined", ...now } });
    await w.visit(B);
    expect(await w.requests(B)).toEqual([]);
  });

  test("a block and its end leave such a request answered, and one that is newer is listed", async () => {
    const w = people();
    w.nameless(C, A, "2026-12-01T00:00:00Z");
    w.at("00:01:00");
    const sent = await w.sentBy(async () =>
      expect(await w.graph.block(A, C)).toEqual({ ok: true, value: { waiting: false } }),
    );
    // Only A's own request to follow C is taken back there, which says nothing of a block.
    expect(sent).toEqual(["A remove sh.unset.graph.followRequest in at:space/C/sh.unset.space.inbox/self"]);
    expect(w.kept(A)).toMatchObject({ "block C": { subject: "C", createdAt: T("00:01:00") } });
    w.at("00:02:00");
    expect(await w.sentBy(async () => expect((await w.graph.unblock(A, C)).ok).toBe(true))).toEqual([]);
    expect(w.kept(A)).toEqual({
      "friendRequest self from C": { subject: "A", createdAt: "2026-12-01T00:00:00Z" },
      "answer friend:C": {
        subject: "C",
        kind: "friend",
        answer: "denied",
        createdAt: T("00:02:00"),
        until: T("00:02:00"),
      },
    });
    await w.visit(A);
    expect(await w.requests(A)).toEqual([]);
    expect(w.kept(C)).toEqual({});

    // By a clock that is ahead of ours.
    w.nameless(C, A, T("00:30:00"));
    expect(await w.requests(A)).toEqual([["C", T("00:30:00")]]);
    await w.visit(A);
    expect(await w.requests(A)).toEqual([["C", T("00:30:00")]]);
  });

  /** The requests about the records other apps read in a life of friendships, read, written or published. */
  async function aboutPortable(portable: boolean) {
    const w = people(portable);
    await w.graph.ask(A, B, "friend");
    await w.visit(B);
    await w.graph.answer(B, A, true);
    await w.visit(A, B);
    await w.graph.end(A, B, "friend");
    await w.visit(B, A);
    await w.graph.ask(A, B, "friend");
    await w.graph.ask(B, A, "friend");
    await w.graph.answer(B, A, false);
    await w.visit(A, B);
    w.nameless(C, A, "2026-12-01T00:00:00Z");
    await w.graph.block(A, C);
    await w.graph.unblock(A, C);
    await w.graph.inbox(A);
    const about = w.asked.filter(({ args }) => JSON.stringify(args).includes("sh.unset.friendship."));
    return [...new Set(about.map(({ to, method }) => `${to}.${method}`))];
  }

  test("no data server is asked for the records other apps read, nor given one", async () => {
    expect(await aboutPortable(false)).toEqual([]);
    // The same story asks for them, and writes them, once they are on.
    expect(await aboutPortable(true)).toContain("foreign.create");
    expect(await aboutPortable(true)).toContain("reader.list");
  });
});

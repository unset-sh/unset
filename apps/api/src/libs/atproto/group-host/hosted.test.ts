import { describe, expect, test } from "bun:test";
import { type Did, IdentityError, parseDid } from "../../../shared/identity/index.ts";
import { didDocument, identityOver, plcAnswering } from "../identity.fake.ts";
import { confirmEach, createHostedGroups } from "./hosted.ts";

const HOST = new URL("https://groups.unset.name");
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const HANDLE = "riders.c.unset.name";

/** A network where `handle` names `names`, and the group's document is `document`. */
function hosted(document: object | undefined, names: string = GROUP) {
  const plc = plcAnswering((did) => (did === GROUP ? document : undefined));
  const identity = identityOver({
    fetch: plc,
    txt: async (name) => (name === `_atproto.${HANDLE}` ? [`did=${names}`] : null),
  });
  return createHostedGroups({ url: HOST, identity });
}

describe("whether a group is one of our host's", () => {
  test("its document names the host, and its handle and DID name each other", async () => {
    expect(await hosted(didDocument(GROUP, HOST.origin, [HANDLE]))(GROUP)).toEqual({ ok: true, handle: HANDLE });
  });

  test("an account on another server is none, nor is a DID with no document or no DID at all", async () => {
    const none = { ok: false, reason: "not_found" } as const;
    expect(await hosted(didDocument(GROUP, "https://pds.unset.name", [HANDLE]))(GROUP)).toEqual(none);
    expect(await hosted(didDocument(GROUP, "http://groups.unset.name", [HANDLE]))(GROUP)).toEqual(none);
    expect(await hosted(undefined)(GROUP)).toEqual(none);
    expect(await hosted(undefined)("did:plc:short")).toEqual(none);
  });

  test("a handle that names someone else, or that its document does not claim, is none", async () => {
    const none = { ok: false, reason: "not_found" } as const;
    const other = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    expect(await hosted(didDocument(GROUP, HOST.origin, [HANDLE]), other)(GROUP)).toEqual(none);
    expect(await hosted(didDocument(GROUP, HOST.origin))(GROUP)).toEqual(none);
  });

  test("a lookup that got no answer says so, and is not taken for a no", async () => {
    const identity = { resolve: () => Promise.reject(new IdentityError("unavailable")) };
    expect(await createHostedGroups({ url: HOST, identity })(GROUP)).toEqual({ ok: false, reason: "unavailable" });
    const unheard = { did: GROUP, pds: HOST, handle: { status: "unavailable" } } as const;
    const silent = { resolve: () => Promise.resolve(unheard) };
    expect(await createHostedGroups({ url: HOST, identity: silent })(GROUP)).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  test("while a handle cannot be asked for, the name it was last verified under is shown", async () => {
    const held = { did: GROUP, pds: HOST, handle: { status: "last_known", handle: HANDLE } } as never;
    const identity = { resolve: () => Promise.resolve(held) };
    expect(await createHostedGroups({ url: HOST, identity })(GROUP)).toEqual({ ok: true, handle: HANDLE });
  });
});

describe("a list of groups", () => {
  const many = Array.from({ length: 40 }, (_, at) => ({ did: `did:plc:${String(at)}` as Did }));

  test("is asked about a few at a time, and keeps its order", async () => {
    let [now, most] = [0, 0];
    const read = await confirmEach(
      many,
      async () => {
        most = Math.max(most, (now += 1));
        await Bun.sleep(1);
        now -= 1;
        return { ok: true, handle: HANDLE };
      },
      AbortSignal.timeout(5_000),
    );
    expect(read.confirmed.map(({ group }) => group)).toEqual(many);
    expect(read.unheard).toBe(0);
    expect(most).toBe(10);
  });

  test("leaves out what is no group of the host, and counts what got no answer in time", async () => {
    const read = await confirmEach(
      many.slice(0, 12),
      async ({ length }) => (length === 9 ? { ok: false, reason: "not_found" } : new Promise<never>(() => undefined)),
      AbortSignal.timeout(20),
    );
    expect(read).toEqual({ confirmed: [], unheard: 2 });
  });
});

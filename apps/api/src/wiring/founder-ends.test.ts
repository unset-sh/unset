// Ending the founders a founding left, with the group host standing in; community-rights.check.ts asks a real one.
import { describe, expect, test } from "bun:test";
import { createGroupFounders } from "../libs/atproto/group-host/founders.ts";
import type { ServiceIdentity } from "../libs/atproto/service-identity.ts";
import type { Did } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { createFounderEndPass } from "./founder-ends.ts";

const UNSET = "did:web:unset.test";
const NOW = new Date("2026-12-23T12:00:00.000Z");
const person = (letter: string) => `did:plc:${letter.repeat(24)}`;
type Entry = { readonly did: string; readonly admittedBy?: string; readonly admittedAt: string };
const founder = (letter: string, minutes: number, admittedBy: string | undefined = UNSET): Entry => ({
  did: person(letter),
  admittedAt: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
  ...(admittedBy === undefined ? {} : { admittedBy }),
});

/** A host with these founders, a page of two at a time; `leads` is the cursor its last page gives all the same. */
function host(
  listed: Entry[],
  refuses: string[] = [],
  leads?: unknown,
  refusal = () => new Response(null, { status: 502 }),
) {
  const [logged, ended]: [unknown[], string[]] = [[], []];
  const log = {
    info: (event: string, fields: unknown) => void logged.push([event, fields]),
    warn: (event: string, fields: unknown) => void logged.push([event, fields]),
  } as unknown as Logger;
  const identity = { did: UNSET, signServiceJwt: async ({ lxm }: { lxm: string }) => `unset-${lxm}` };
  const founders = createGroupFounders({
    url: new URL("https://groups.unset.test"),
    did: "did:web:groups.unset.test",
    identity: identity as unknown as ServiceIdentity,
    fetch: async (input, init) => {
      const url = new URL(input as URL);
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer unset-${url.pathname.slice(6)}`);
      if (url.pathname.endsWith("removeFounder")) {
        const { did } = JSON.parse(init?.body as string) as { did: string };
        if (refuses.includes(did)) return refusal();
        ended.push(did);
        return Response.json({});
      }
      const from = Number(url.searchParams.get("cursor") ?? 0);
      const more = from + 2 < listed.length;
      const last = leads === undefined ? {} : { cursor: leads };
      return Response.json({
        founders: listed.slice(from, from + 2),
        ...(more ? { cursor: String(from + 2) } : last),
      });
    },
  });
  const pass = createFounderEndPass({ log, now: () => NOW, founders });
  return { founders, run: () => pass(AbortSignal.timeout(5_000)), ended, logged };
}

describe("founders a founding left on the group host", () => {
  test("those unset admitted are ended once their founding must be over, on every page", async () => {
    const { run, ended, logged } = host([founder("a", 1), founder("b", 3), founder("c", 60), founder("d", 9_000)]);
    await run();
    expect(ended).toEqual([person("b"), person("c"), person("d")]);
    expect(logged).toEqual([["community.founder_ended", { count: 3 }]]);
  });

  test("one the host's operator or an invite code admitted stays", async () => {
    const byCode = { did: person("a"), admittedAt: founder("a", 60).admittedAt };
    const { run, ended, logged } = host([byCode, founder("b", 60, "did:web:operator.test")]);
    await run();
    expect(ended).toEqual([]);
    expect(logged).toEqual([]);
  });

  test("a list too long to read to its end is said so, and says of nobody that they are not on it", async () => {
    const others = Array.from({ length: 19 }, () => founder("z", 60, "did:web:operator.test"));
    const { founders, run, ended, logged } = host([founder("a", 60), ...others, founder("b", 60)]);
    await run();
    expect(ended).toEqual([person("a")]);
    expect(logged).toEqual([
      ["community.founder_kept", { kind: "FounderListCut" }],
      ["community.founder_ended", { count: 1 }],
    ]);
    expect(await founders.admits(person("a") as Did)).toBe(true);
    await expect(founders.admits(person("b") as Did)).rejects.toThrow("too long");
    const short = host([founder("a", 60, "did:web:operator.test")]);
    expect(await short.founders.admits(person("a") as Did)).toBe(false);
  });

  test("one the host keeps is logged, without who, and the others still end", async () => {
    const { run, ended, logged } = host([founder("a", 60), founder("b", 60)], [person("a")]);
    await run();
    expect(ended).toEqual([person("b")]);
    expect(logged).toEqual([
      ["community.founder_kept", { status: 502 }],
      ["community.founder_ended", { count: 1 }],
    ]);
  });

  test("an answer that is not the host's own ends nobody, and the others still end", async () => {
    const page = () => new Response("<p>Back soon</p>", { headers: { "content-type": "text/html" } });
    const { run, ended, logged } = host([founder("a", 60), founder("b", 60)], [person("a")], undefined, page);
    await run();
    expect(ended).toEqual([person("b")]);
    expect(logged).toEqual([
      ["community.founder_kept", { status: 502 }],
      ["community.founder_ended", { count: 1 }],
    ]);
  });

  test("a list that leads back to itself is not taken as read to its end", async () => {
    const { founders, run, ended, logged } = host([founder("a", 60), founder("c", 60)], [], "0");
    await run();
    expect(ended).toEqual([person("a"), person("c")]);
    expect(logged).toEqual([
      ["community.founder_kept", { kind: "FounderListCut" }],
      ["community.founder_ended", { count: 2 }],
    ]);
    await expect(founders.admits(person("b") as Did)).rejects.toThrow("too long");
  });

  // The host leaves the cursor out at the end, and only there (group-host v0.13.0).
  test.each([7, {}, null, ""])("a last page with the cursor %p is not the end of the list", async (cursor) => {
    const listed = [founder("a", 60), founder("b", 60), founder("c", 60)];
    const { founders, run, ended, logged } = host(listed, [], cursor);
    await run();
    expect(ended).toEqual([person("a"), person("b"), person("c")]);
    expect(logged).toEqual([
      ["community.founder_kept", { kind: "FounderListCut" }],
      ["community.founder_ended", { count: 3 }],
    ]);
    await expect(founders.admits(person("d") as Did)).rejects.toThrow("too long");
  });
});

// The PDS part of the staging reset, on a real PDS: what it takes from an account and what it leaves. Run from the root:
//   bun run with:pds bun test ./deploy/environments/staging/reset/spaces.check.ts
import { expect, test } from "bun:test";
import { join } from "node:path";
import { newAccount, pdsCall } from "../../../../apps/api/src/libs/atproto/accounts.check.ts";
import { applyWrites, context, createSpace } from "../../../../apps/api/src/libs/atproto/pds/space-client.ts";
import type { Did } from "../../../../apps/api/src/shared/identity/index.ts";

const container = process.env.PDS_CONTAINER;
if (container === undefined) throw new Error("run it with `bun run with:pds`");
const PRIVATE = "sh.unset.space.private";
const INBOX = "sh.unset.space.inbox";
const FRIENDS = "sh.unset.space.friends";
const COMMUNITY = "sh.unset.community";
const KEYS = "sh.unset.chat.keyBackup";
const own = { $type: "com.atproto.personalspace.policy" };
const shared = { $type: "com.atproto.memberspace.policy", publicWrite: true };

async function docker(args: readonly string[], stdin = "") {
  const child = Bun.spawn(["docker", ...args], { stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const [out, error, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, says: out + error };
}
const reset = async (args: readonly string[], members: readonly string[]) => {
  await docker(["cp", join(import.meta.dir, "spaces.ts"), `${container}:/app/reset-spaces.ts`]);
  return docker(["exec", "-i", container, "node", "reset-spaces.ts", ...args], members.join("\n"));
};

const as = async <T>(did: Did, use: Parameters<typeof pdsCall<T>>[2]): Promise<T> => {
  const result = await pdsCall(context(), did, use, { idempotent: false });
  if (result.kind !== "ok") throw new Error(JSON.stringify(result));
  return result.value;
};
const space = (did: Did, spaceType: string, policy: { readonly $type: string }, skey = "self") =>
  as(did, async (_agent, client) => (await createSpace(client, { spaceType, skey, policy })) as string);
const save = (did: Did, where: string, collection: string, rkey: string, value: object = {}) =>
  as(did, (_agent, client) =>
    applyWrites(client, where, [
      {
        $type: "com.atproto.space.applyWrites#create",
        collection,
        rkey,
        value: { $type: collection, createdAt: new Date().toISOString(), ...value },
      },
    ]),
  );
/** Every collection the account has in a space, one for each record; null when it has no such space. */
const held = (did: Did, where: string) =>
  as(did, async (agent) => {
    const query = new URLSearchParams({ space: where, repo: did, limit: "100" });
    const answer = await agent.fetchHandler(`/xrpc/com.atproto.space.listRecords?${query.toString()}`, {});
    if (!answer.ok) return null;
    const { records } = (await answer.json()) as { records: { collection: string }[] };
    return records.map(({ collection }) => collection).sort();
  });
const spacesOf = (did: Did, spaceType: string) =>
  as(did, async (agent) => {
    const query = new URLSearchParams({ spaceType, spaceDid: did });
    const answer = await agent.fetchHandler(`/xrpc/com.atproto.space.listSpaces?${query.toString()}`, {});
    return ((await answer.json()) as { spaces: { space: string }[] }).spaces.map((one) => one.space);
  });
const upload = (did: Did, text: string) =>
  as(did, async (agent) => {
    const answer = await agent.fetchHandler("/xrpc/com.atproto.repo.uploadBlob", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
    return ((await answer.json()) as { blob: { ref: { $link: string } } }).blob;
  });
/** How many files the PDS keeps for the account's pictures and other blobs. */
const files = async (did: Did) =>
  (await docker(["exec", container, "sh", "-c", `find /home/node/blocks/${did} -type f | wc -l`])).says.trim();

test("the reset takes a member's unset spaces, and leaves chat keys, communities, other apps and public records", async () => {
  const [one, two] = [(await newAccount()).did, (await newAccount()).did];
  // One: two private spaces, the second with a copy of their chat keys; an inbox; a picture for friends.
  const first = await space(one, PRIVATE, own);
  const second = await space(one, PRIVATE, own, "older");
  const inbox = await space(one, INBOX, shared);
  const friends = await space(one, FRIENDS, shared);
  const community = await space(one, COMMUNITY, shared);
  const other = await space(one, "com.example.space", own);
  await save(one, first, "sh.unset.bookmark", "a");
  await save(one, first, "sh.unset.actor.preferences", "self");
  await save(one, second, "sh.unset.notification.settings", "self");
  await save(one, second, KEYS, "self", { version: 1, backup: await upload(one, "keys") });
  await save(one, friends, "sh.unset.embed.image", "p", { image: await upload(one, "picture") });
  await save(one, community, "sh.unset.card", "c");
  await save(one, other, "com.example.note", "n");
  await as(one, async (agent) => {
    const record = { $type: "sh.unset.card", createdAt: new Date().toISOString() };
    await agent.com.atproto.repo.createRecord({ repo: one, collection: "sh.unset.card", record, validate: false });
  });
  // Two: only a request in the first one's inbox, which their own server keeps.
  await save(two, inbox, "sh.unset.graph.request", "r");
  expect(await files(one)).toBe("2");

  const before = await reset([], [one, two, "did:plc:elsewhere"]);
  expect(before).toMatchObject({ code: 0 });
  expect(before.says).toContain("spaces: accounts: 2\n");
  expect(before.says).toContain("spaces: spaces: 5\n");
  expect(before.says).toContain("spaces: records: 5\n");
  expect(before.says).toContain("spaces: chat key copies kept: 1\n");
  expect(before.says).toContain("another server: 1\n");
  expect(before.says).toContain("dry run");
  expect(before.says).not.toContain("did:");
  expect(await held(one, first)).toHaveLength(2);

  const after = await reset(["--run"], [one, two]);
  expect(after).toMatchObject({ code: 0 });
  expect(after.says).not.toContain("did:");
  expect(await spacesOf(one, PRIVATE)).toEqual([second]);
  expect(await held(one, second)).toEqual([KEYS]);
  for (const type of [INBOX, FRIENDS]) expect(await spacesOf(one, type)).toEqual([]);
  expect(await held(one, community)).toEqual(["sh.unset.card"]);
  expect(await held(one, other)).toEqual(["com.example.note"]);
  expect(await files(one)).toBe("1");
  const cards = await as(one, async (agent) =>
    agent.com.atproto.repo.listRecords({ repo: one, collection: "sh.unset.card" }),
  );
  expect(cards.data.records).toHaveLength(1);

  // A second run finds nothing more, and the member can start again in the same places.
  expect((await reset(["--run"], [one, two])).says).toContain("spaces: records: 0\n");
  const again = await space(one, INBOX, shared);
  expect(again).toBe(inbox);
  await save(two, again, "sh.unset.graph.request", "r");
  await save(one, second, "sh.unset.card", "new");
  expect(await held(one, second)).toEqual(["sh.unset.card", KEYS].sort());
}, 120_000);

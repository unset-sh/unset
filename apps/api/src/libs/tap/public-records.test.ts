import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { PUBLIC_RECORDS } from "./public-records.ts";

/** Written in a space, never in a member's public repo. */
const IN_A_SPACE = [
  "sh.unset.actor.preferences",
  "sh.unset.bookmark",
  "sh.unset.chat.keyBackup",
  "sh.unset.community.joinForm",
  "sh.unset.fence",
  "sh.unset.friendship.request",
  "sh.unset.friendship.response",
  "sh.unset.graph.answer",
  "sh.unset.graph.block",
  "sh.unset.graph.delivery",
  "sh.unset.graph.followRequest",
  "sh.unset.graph.friendRequest",
  "sh.unset.graph.mute",
  "sh.unset.graph.notice",
  "sh.unset.notification.settings",
];

test("every sh.unset record type is either public or named here as one of a space", async () => {
  const folder = join(import.meta.dirname, "../../../../../packages/lexicons/lexicons/sh/unset");
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".json"));
  type Document = { id: string; defs: { main?: { type?: string } } };
  const documents = await Promise.all(
    files.map(async (file) => (await Bun.file(join(folder, file)).json()) as Document),
  );
  const records = documents.filter(({ defs }) => defs.main?.type === "record").map(({ id }) => id);
  expect(records.sort()).toEqual([...PUBLIC_RECORDS.keys(), ...IN_A_SPACE].sort());
});

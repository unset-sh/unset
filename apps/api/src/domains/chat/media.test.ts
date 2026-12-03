import { describe, expect, test } from "bun:test";
import type { ChatServer, ChatUpload, Localpart, MediaId } from "./account.ts";
import { createDeleteChatMedia } from "./media.ts";

const LOCAL = "c".repeat(24) as Localpart;
const id = (letter: string) => letter.repeat(24) as MediaId;
const upload = (mediaId: MediaId): ChatUpload => ({ mediaId, key: `local_content/${mediaId.slice(0, 2)}/x` });

/** A homeserver holding `held` for the member, and a bucket that answers `bucketUp`. */
function fakes(initial: MediaId[], options: { bucketUp?: boolean; forgets?: boolean; others?: MediaId[] } = {}) {
  let held = [...initial];
  const steps: string[] = [];
  const server: Pick<ChatServer, "listMedia" | "forgetMedia"> = {
    async listMedia(_localpart, media) {
      if (media !== "all" && media.some((m) => options.others?.includes(m))) return "not_yours";
      const listed = media === "all" ? held.slice(0, 2) : held.filter((m) => media.includes(m));
      steps.push(`list ${listed.length}`);
      return listed.map(upload);
    },
    async forgetMedia(_localpart, media) {
      steps.push(`forget ${media.join(",")}`);
      if (options.forgets === false) return false;
      held = held.filter((m) => !media.includes(m));
      return true;
    },
  };
  const bucket = {
    delete: async (keys: readonly string[]) => (steps.push(`bucket ${keys.length}`), options.bucketUp ?? true),
  };
  return { server, bucket, steps, held: () => held };
}

describe("deleting a member's chat files", () => {
  test("all of them, a batch at a time: the objects go before the homeserver's records", async () => {
    const f = fakes([id("a"), id("b"), id("c")]);
    expect(await createDeleteChatMedia(f.server, f.bucket)(LOCAL, "all")).toBe("deleted");
    expect(f.steps).toEqual([
      "list 2",
      "bucket 2",
      `forget ${id("a")},${id("b")}`,
      "list 1",
      "bucket 1",
      `forget ${id("c")}`,
      "list 0",
    ]);
    expect(f.held()).toEqual([]);
  });

  test("one upload, and another member's is refused without touching the bucket", async () => {
    const f = fakes([id("a"), id("b")], { others: [id("z")] });
    const remove = createDeleteChatMedia(f.server, f.bucket);
    expect(await remove(LOCAL, id("b"))).toBe("deleted");
    expect(f.held()).toEqual([id("a")]);
    expect(await remove(LOCAL, id("z"))).toBe("not_yours");
    expect(f.steps.filter((s) => s.startsWith("bucket"))).toEqual(["bucket 1"]);
  });

  test("a bucket that does not delete keeps the records, so a retry lists the same files", async () => {
    const f = fakes([id("a")], { bucketUp: false });
    expect(await createDeleteChatMedia(f.server, f.bucket)(LOCAL, "all")).toBe("unavailable");
    expect(f.held()).toEqual([id("a")]);
    expect(f.steps).toEqual(["list 1", "bucket 1"]);
    const g = fakes([id("a")], { forgets: false });
    expect(await createDeleteChatMedia(g.server, g.bucket)(LOCAL, "all")).toBe("unavailable");
    expect(g.held()).toEqual([id("a")]);
  });

  test("a homeserver that does not answer is unavailable", async () => {
    const bucket = { delete: async () => expect.unreachable() };
    const down = { listMedia: async () => null, forgetMedia: async () => expect.unreachable() };
    expect(await createDeleteChatMedia(down, bucket)(LOCAL, "all")).toBe("unavailable");
  });
});

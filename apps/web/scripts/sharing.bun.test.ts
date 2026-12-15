import { expect, test } from "bun:test";

const folder = new URL("../static/sharing/", import.meta.url);

test("default_sharing_card_matches_the_workspace_brand_artifact", async () => {
  const source = (await Bun.file(new URL("source.json", folder)).json()) as { path: string; sha256: string };
  expect(source.path).toBe("packages/brand/logo/unset-link-card.png");
  const upstream = Bun.resolveSync("@unset-sh/brand/logo/unset-link-card.png", import.meta.dirname);
  const bytes = Buffer.from(await Bun.file(new URL("unset.png", folder)).arrayBuffer());
  expect(bytes).toEqual(Buffer.from(await Bun.file(upstream).arrayBuffer()));
  expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(source.sha256);
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(bytes.readUInt32BE(16)).toBe(1200);
  expect(bytes.readUInt32BE(20)).toBe(630);
});

// The object store against a real S3-compatible server: RustFS (`docker compose up -d` locally). Like the Postgres
// tests, it fails, never skips, without one: the S3_* variables name it. CI starts that server only once
// unset-sh/tooling's check accepts rustfs-image (.github/workflows/ci.yml); until then the shared workflow still
// knows only garage-image.
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createObjectStore, ObjectKeyError, type ObjectStoreOptions } from "./index.ts";

function settings(): ObjectStoreOptions {
  const read = (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`object-store.test.ts needs an S3 server: set ${name} (see compose.yaml)`);
    return value;
  };
  return {
    endpoint: read("S3_ENDPOINT"),
    region: read("S3_REGION"),
    bucket: read("S3_BUCKET"),
    accessKeyId: read("S3_ACCESS_KEY_ID"),
    secretAccessKey: read("S3_SECRET_ACCESS_KEY"),
  };
}

const store = createObjectStore(settings());
const key = () => `test/${randomUUID()}.bin`;

describe("object store", () => {
  test("puts_gets_and_replaces_an_object", async () => {
    const at = key();
    await store.put(at, new Uint8Array([1, 2, 3]), "application/octet-stream");
    expect(await store.get(at)).toEqual(new Uint8Array([1, 2, 3]));
    await store.put(at, new TextEncoder().encode("second"), "text/plain");
    expect(new TextDecoder().decode(await store.get(at))).toBe("second");
  });

  test("a_missing_object_is_undefined_and_deleting_twice_succeeds", async () => {
    const at = key();
    expect(await store.get(at)).toBeUndefined();
    await store.put(at, new Uint8Array([9]), "application/octet-stream");
    await store.delete(at);
    expect(await store.get(at)).toBeUndefined();
    await store.delete(at);
  });

  test("keys_that_read_as_paths_or_leave_the_form_are_refused_before_any_request", async () => {
    for (const bad of [
      "",
      "/lead",
      "trail/",
      "a//b",
      "..",
      "a/../b",
      "./a",
      "Caps",
      "sp ace",
      "a\nb",
      "a?b",
      "%2e%2e",
      "x".repeat(513),
    ]) {
      await expect(store.put(bad, new Uint8Array(), "text/plain"), JSON.stringify(bad)).rejects.toBeInstanceOf(
        ObjectKeyError,
      );
      await expect(store.get(bad)).rejects.toBeInstanceOf(ObjectKeyError);
      await expect(store.delete(bad)).rejects.toBeInstanceOf(ObjectKeyError);
    }
    // Dots inside a segment are fine.
    await store.put("test/a.b..c", new Uint8Array([1]), "text/plain");
    await store.delete("test/a.b..c");
  });

  test("a_wrong_secret_is_refused", async () => {
    const wrong = createObjectStore({ ...settings(), secretAccessKey: "not-the-secret-not-the-secret-not" });
    await expect(wrong.put(key(), new Uint8Array([1]), "text/plain")).rejects.toThrow();
    await expect(wrong.get(key())).rejects.toThrow();
  });
});

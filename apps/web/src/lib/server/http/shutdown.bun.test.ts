// Web's stop against the time its container has. It reads YAML with Bun, so it runs there.
import { expect, test } from "bun:test";
import { defineConfig, loadConfig } from "@unset-sh/server-kit";
import { deployedGraceMs } from "@unset-sh/server-kit/test-grace";
import { httpKitConfig } from "./config.ts";
import { HOOK_TIMEOUT_MS } from "./shutdown.ts";

test("web's container waits for longer than requests, close hooks and the exit may take", async () => {
  const { SHUTDOWN_GRACE_MS } = loadConfig(defineConfig({ ...httpKitConfig }), {
    ORIGIN: "https://unset.sh",
    HTTP_ALLOWED_HOSTS: "unset.sh",
    TRUSTED_PROXY_MODE: "socket",
  });
  expect(await deployedGraceMs("web")).toBeGreaterThan(SHUTDOWN_GRACE_MS + HOOK_TIMEOUT_MS + 1_000);
});

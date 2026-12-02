import { defineConfig } from "@playwright/test";

// The chat browser test runs against the HTTPS stack in deploy/environments/chatbrowser, never a dev server.
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  use: { ignoreHTTPSErrors: false },
});

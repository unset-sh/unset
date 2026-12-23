import { defineConfig } from "@playwright/test";
import base from "../../playwright.config.ts";

// The rehearsal of the staging move (deploy/environments/staging/rehearsal/README.md): one browser session that signs
// in before the move, after it, and after going back. On a GitHub runner only, since it replaces the whole stack.
export default defineConfig({
  ...base,
  testDir: ".",
  testMatch: "move.ts",
  globalSetup: "../members.ts",
  // Of the chat suite only what makes two members who have talked, then the move.
  grep: [/ [123]\. /, / move: /],
  projects: [
    {
      name: "move",
      outputDir: "../../../../.agents/artifacts/staging-move/results",
      use: base.projects?.[0]?.use ?? {},
    },
  ],
});

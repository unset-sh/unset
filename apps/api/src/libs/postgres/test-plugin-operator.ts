// Test support: the operator's plugin command, as it is typed, against a test database.
import { runSwitch } from "@unset-sh/db/plugin-switch";
import { adminConnection } from "@unset-sh/db/test-database";

/**
 * Runs the command with `words`, a name and a reason, and answers how it ended and what it said. `list` is the image's
 * list of approved packages; the repository's when left out.
 */
export const pluginOperator =
  (database: string) =>
  (words: readonly string[], list?: string): ReturnType<typeof runSwitch> =>
    runSwitch(
      [...words, "--by", "an operator", "--reason", "the check"],
      () => Promise.resolve(adminConnection(database)),
      list,
    );

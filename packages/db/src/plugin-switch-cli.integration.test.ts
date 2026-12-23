// Switching a plugin off for everyone and on again (plugin-switch-cli.ts) against real Postgres: each change is a row
// that names who and why, two at once never lose one, and the API's role can read them and nothing more.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { type PluginSwitchChange, readChange, switchPlugin } from "./plugin-switch-cli.ts";
import { adminConnection, startTestPostgres, type TestPostgres } from "./test-database.ts";

const AUTHOR = "did:web:unset.sh";
const change = (plugin: string, off: boolean): PluginSwitchChange => ({
  author: AUTHOR,
  plugin,
  off,
  operator: "an operator",
  reason: "it answers wrongly",
});

let postgres: TestPostgres;
let database: string;
let admin: SQL;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  admin = adminConnection(database);
});
afterAll(async () => {
  await admin?.close();
  await postgres?.stop();
});

const rows = async (plugin: string) =>
  Array.from(
    (await admin`SELECT change, off, operator, reason, db_user = session_user AS logged_in, at <= now() AS dated
      FROM app.plugin_switch WHERE plugin = ${plugin} ORDER BY change`) as Iterable<unknown>,
  );

test("each switch is written down with who, why, by which login and when; asking for how it stands adds nothing", async () => {
  expect(await switchPlugin(admin, change("notes", false))).toBeNull();
  expect(await switchPlugin(admin, change("notes", true))).toBe(1);
  expect(await switchPlugin(admin, change("notes", true))).toBeNull();
  expect(await switchPlugin(admin, change("notes", false))).toBe(2);
  const said = { operator: "an operator", reason: "it answers wrongly", logged_in: true, dated: true };
  expect(await rows("notes")).toEqual([
    { change: 1, off: true, ...said },
    { change: 2, off: false, ...said },
  ]);
});

test("of two switches at once one is made, and the other is told", async () => {
  const other = adminConnection(database);
  try {
    const first = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const slow = admin.begin(async (tx) => {
      await switchPlugin(tx, change("twice", true));
      first.resolve();
      await held.promise;
    });
    await first.promise;
    const second = switchPlugin(other, change("twice", true)).then(
      () => "made",
      () => "refused",
    );
    // The second waits for the first one's row; it is let go only once it does.
    const waits = () =>
      postgres.sql(
        database,
        `SELECT count(*) FROM pg_stat_activity WHERE datname = '${database}' AND wait_event_type = 'Lock'`,
      );
    while ((await waits()) === "0") await Bun.sleep(5);
    held.resolve();
    await slow;
    expect(await second).toBe("refused");
    expect(await rows("twice")).toHaveLength(1);
  } finally {
    await other.close();
  }
});

test("the API's role reads the switches and can neither add, change nor delete one", async () => {
  await switchPlugin(admin, change("kept", true));
  const backend = new SQL({ adapter: "postgres", ...(await postgres.connectionAs(database, "backend")), max: 1 });
  try {
    const read = (await backend`SELECT off FROM app.plugin_switch WHERE plugin = 'kept'`) as Iterable<unknown>;
    expect(Array.from(read)).toEqual([{ off: true }]);
    for (const write of [
      "INSERT INTO app.plugin_switch (author, plugin, change, off, reason, operator) VALUES ('did:web:a', 'kept', 2, false, 'r', 'o')",
      "UPDATE app.plugin_switch SET off = false",
      "DELETE FROM app.plugin_switch",
    ])
      expect(
        await backend.unsafe(write).then(
          () => "done",
          (e: { errno?: string }) => e.errno,
        ),
      ).toBe("42501");
  } finally {
    await backend.close();
  }
});

test("the switch's own login adds a change as itself, and can neither read who made one nor do anything else", async () => {
  const connection = await postgres.connectionAs(database, "plugin_operator");
  const operator = new SQL({ adapter: "postgres", ...connection, max: 1 });
  const answer = (statement: string) =>
    operator.unsafe(statement).then(
      () => "done",
      (e: { errno?: string }) => e.errno,
    );
  try {
    expect(await switchPlugin(operator, change("own", true))).toBe(1);
    expect(await postgres.sql(database, "SELECT db_user FROM app.plugin_switch WHERE plugin = 'own'")).toBe(
      "plugin_operator",
    );
    for (const refused of [
      "SELECT operator FROM app.plugin_switch",
      "SELECT reason FROM app.plugin_switch",
      "INSERT INTO app.plugin_switch (author, plugin, change, off, reason, operator, db_user) VALUES ('did:web:a', 'own', 9, false, 'r', 'o', 'migrator')",
      "INSERT INTO app.plugin_switch (author, plugin, change, off, reason, operator, at) VALUES ('did:web:a', 'own', 9, false, 'r', 'o', now())",
      "UPDATE app.plugin_switch SET off = false",
      "DELETE FROM app.plugin_switch",
      "SELECT 1 FROM app.plugin_installation",
      "SELECT 1 FROM auth.user",
    ])
      expect([refused, await answer(refused)]).toEqual([refused, "42501"]);
  } finally {
    await operator.close();
  }
});

test.each([
  ["its own login", undefined],
  ["the migrator's", "migrator"],
] as const)(
  "the command switches with %s, and says how it ended",
  async (_what, user) => {
    const plugin = user ?? "command";
    const folder = mkdtempSync(join(tmpdir(), "unset-switch-"));
    const { password } = await postgres.connectionAs(database, "plugin_operator");
    writeFileSync(join(folder, "password"), user === undefined ? String(password) : postgres.migratorPassword);
    const run = async (...args: string[]) => {
      const child = Bun.spawn(
        [process.execPath, "--no-env-file", join(import.meta.dir, "plugin-switch-cli.ts"), ...args],
        {
          env: {
            PG_HOST: postgres.host,
            PG_PORT: String(postgres.port),
            PG_DATABASE: database,
            ...(user === undefined ? {} : { PG_USER: user }),
            PG_PASSWORD_FILE: join(folder, "password"),
            PG_SSLMODE: "disable",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const said = (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
      return `${await child.exited} ${said.trim()}`;
    };
    const why = ["--by", "an operator", "--reason", "it answers wrongly"];
    try {
      expect(await run("off", AUTHOR, plugin)).toStartWith("2 usage:");
      expect(await run("off", AUTHOR, plugin, ...why)).toBe("0 off, change 1");
      expect(await run("off", AUTHOR, plugin, ...why)).toBe("0 already off");
      expect(await run("on", AUTHOR, plugin, ...why)).toBe("0 on, change 2");
      expect(await run("off", "not a did", plugin, ...why)).toStartWith("1 plugin-switch: not switched");
      expect(
        await postgres.sql(database, `SELECT DISTINCT db_user FROM app.plugin_switch WHERE plugin = '${plugin}'`),
      ).toBe(user ?? "plugin_operator");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
  30_000,
);

test.each([
  [["off", AUTHOR, "notes", "--by", "me", "--reason", "why"], true],
  [["on", AUTHOR, "notes", "--by", "me", "--reason", "why"], false],
])("reads %p", (args, off) => {
  expect(readChange(args)).toEqual({ author: AUTHOR, plugin: "notes", off, operator: "me", reason: "why" });
});

test.each([
  [["off", AUTHOR, "notes"]],
  [["off", AUTHOR, "notes", "--by", "me"]],
  [["off", AUTHOR, "notes", "--by", "me", "--reason", ""]],
  [["stop", AUTHOR, "notes", "--by", "me", "--reason", "why"]],
  [["off", AUTHOR, "notes", "more", "--by", "me", "--reason", "why"]],
  [["off", AUTHOR, "notes", "--by", "me", "--reason", "why", "--force"]],
])("refuses %p", (args) => {
  expect(readChange(args)).toBeNull();
});

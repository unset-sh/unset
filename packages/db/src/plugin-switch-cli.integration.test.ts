// Approving a plugin's package and switching it off for everyone (plugin-switch-cli.ts) against real Postgres: each change is a row
// that names who and why, two at once never lose one, and the API's role can read them and nothing more.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { type PluginSwitchChange, readChange, switchPlugin } from "./plugin-switch-cli.ts";
import { adminConnection, startTestPostgres, type TestPostgres } from "./test-database.ts";

const AUTHOR = "did:web:unset.sh";
const [PACKAGE, LATER] = ["a".repeat(64), "b".repeat(64)] as const;
const change = (plugin: string, approved: string | null): PluginSwitchChange => ({
  author: AUTHOR,
  plugin,
  package: approved,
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
    (await admin`SELECT change, off, package, operator, reason, db_user = session_user AS logged_in, at <= now() AS dated
      FROM app.plugin_switch WHERE plugin = ${plugin} ORDER BY change`) as Iterable<unknown>,
  );

test("each switch is written down with who, why, by which login and when; asking for how it stands adds nothing", async () => {
  expect(await switchPlugin(admin, change("notes", PACKAGE))).toBe(1);
  expect(await switchPlugin(admin, change("notes", PACKAGE))).toBeNull();
  expect(await switchPlugin(admin, change("notes", LATER))).toBe(2);
  expect(await switchPlugin(admin, change("notes", null))).toBe(3);
  expect(await switchPlugin(admin, change("notes", null))).toBeNull();
  expect(await switchPlugin(admin, change("notes", LATER))).toBe(4);
  const said = { operator: "an operator", reason: "it answers wrongly", logged_in: true, dated: true };
  expect(await rows("notes")).toEqual([
    { change: 1, off: false, package: PACKAGE, ...said },
    { change: 2, off: false, package: LATER, ...said },
    { change: 3, off: true, package: null, ...said },
    { change: 4, off: false, package: LATER, ...said },
  ]);
});

test("of two switches at once one is made, and the other is told", async () => {
  const other = adminConnection(database);
  try {
    const first = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const slow = admin.begin(async (tx) => {
      await switchPlugin(tx, change("twice", null));
      first.resolve();
      await held.promise;
    });
    await first.promise;
    const second = switchPlugin(other, change("twice", null)).then(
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
  await switchPlugin(admin, change("kept", null));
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

/** The approved packages in the image, and Hello's among them. */
const LIST = join(import.meta.dir, "../../plugins/approved.json");
const HELLO = (JSON.parse(readFileSync(LIST, "utf8")) as { author: string; name: string; hash: string }[]).find(
  ({ name }) => name === "hello",
) ?? { author: "", name: "", hash: "" };

test("the command switches with the migrator's credentials, and says how it ended", async () => {
  const folder = mkdtempSync(join(tmpdir(), "unset-switch-"));
  writeFileSync(join(folder, "password"), postgres.migratorPassword);
  const runIn = async (source: string, ...args: string[]) => {
    const child = Bun.spawn([process.execPath, "--no-env-file", join(source, "plugin-switch-cli.ts"), ...args], {
      env: {
        UNSET_ENV: "test",
        UNSET_COMMIT: "0".repeat(40),
        PG_HOST: postgres.host,
        PG_PORT: String(postgres.port),
        PG_DATABASE: database,
        PG_USER: "migrator",
        PG_PASSWORD_FILE: join(folder, "password"),
        PG_SSLMODE: "disable",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const said = (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
    return `${await child.exited} ${said.trim()}`;
  };
  const run = (...args: string[]) => runIn(import.meta.dir, ...args);
  const why = ["--by", "an operator", "--reason", "it answers wrongly"];
  try {
    expect(await run("off", AUTHOR, "command")).toStartWith("2 usage:");
    expect(await run("off", AUTHOR, "command", ...why)).toBe("0 off, change 1");
    expect(await run("off", AUTHOR, "command", ...why)).toBe("0 already off");
    expect(await run("on", AUTHOR, "command", ...why)).toStartWith("2 usage:");
    expect(await run("on", HELLO.author, "hello", HELLO.hash, ...why)).toBe("0 on, change 1");
    // A package the image does not hold, under another author or name too, changes nothing.
    for (const [author, plugin, approved] of [
      [HELLO.author, "hello", PACKAGE],
      ["did:web:other.example", "hello", HELLO.hash],
      [HELLO.author, "command", HELLO.hash],
    ] as const)
      expect(await run("on", author, plugin, approved, ...why)).toStartWith("1 plugin-switch: not approved");
    expect(await rows("hello")).toMatchObject([{ change: 1, package: HELLO.hash }]);
    expect(await rows("command")).toHaveLength(1);
    // Without a list nothing can be approved, and a plugin can still be switched off.
    const source = join(folder, "packages/db/src");
    cpSync(import.meta.dir, source, { recursive: true });
    symlinkSync(join(import.meta.dir, "../node_modules"), join(folder, "packages/db/node_modules"));
    expect(await runIn(source, "on", HELLO.author, "hello", HELLO.hash, ...why)).toStartWith(
      "1 plugin-switch: not approved",
    );
    expect(await runIn(source, "off", HELLO.author, "hello", ...why)).toBe("0 off, change 2");
    expect(await run("off", "not a did", "command", ...why)).toStartWith("1 plugin-switch: not switched");
    expect(
      await postgres.sql(database, "SELECT DISTINCT db_user FROM app.plugin_switch WHERE plugin = 'command'"),
    ).toBe("migrator");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 30_000);

test.each([
  [["off", AUTHOR, "notes", "--by", "me", "--reason", "why"], null],
  [["on", AUTHOR, "notes", PACKAGE, "--by", "me", "--reason", "why"], PACKAGE],
])("reads %p", (args, approved) => {
  expect(readChange(args)).toEqual({
    author: AUTHOR,
    plugin: "notes",
    package: approved,
    operator: "me",
    reason: "why",
  });
});

test.each([
  [["off", AUTHOR, "notes"]],
  [["off", AUTHOR, "notes", "--by", "me"]],
  [["off", AUTHOR, "notes", "--by", "me", "--reason", ""]],
  [["stop", AUTHOR, "notes", "--by", "me", "--reason", "why"]],
  [["on", AUTHOR, "notes", "--by", "me", "--reason", "why"]],
  [["on", AUTHOR, "notes", "2.3.0", "--by", "me", "--reason", "why"]],
  [["on", AUTHOR, "notes", PACKAGE, "more", "--by", "me", "--reason", "why"]],
  [["off", AUTHOR, "notes", PACKAGE, "--by", "me", "--reason", "why"]],
  [["off", AUTHOR, "notes", "--by", "me", "--reason", "why", "--force"]],
])("refuses %p", (args) => {
  expect(readChange(args)).toBeNull();
});

// Approving a plugin's package and switching it off for everyone (plugin-switch-cli.ts) against real Postgres: each change is a row
// that names who and why, two at once never lose one, and the API's role can read them and nothing more.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { type PluginSwitchChange, readChange, runSwitch, switchPlugin } from "./plugin-switch-cli.ts";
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

const WHY = ["--by", "an operator", "--reason", "it answers wrongly"];
/** The command in this process, on its own connection; `list` in place of the image's. */
const ends = async (args: readonly string[], list?: string) => {
  const { exit, says } = await runSwitch(args, () => Promise.resolve(adminConnection(database)), list);
  return `${exit} ${says.trim()}`;
};

test("only a package in the image's list, under its author and name, can be approved", async () => {
  expect(await ends(["on", HELLO.author, "hello", HELLO.hash, ...WHY])).toBe("0 on, change 1");
  expect(await ends(["on", HELLO.author, "hello", HELLO.hash, ...WHY])).toBe("0 already on");
  for (const [author, plugin, approved] of [
    [HELLO.author, "hello", PACKAGE],
    ["did:web:other.example", "hello", HELLO.hash],
    [HELLO.author, "command", HELLO.hash],
  ] as const)
    expect(await ends(["on", author, plugin, approved, ...WHY])).toStartWith("1 plugin-switch: not approved");
  expect(await rows("hello")).toMatchObject([{ change: 1, package: HELLO.hash }]);
  expect(await rows("command")).toEqual([]);
});

test("without a list that can be read nothing is approved, and a plugin can still be switched off", async () => {
  const folder = mkdtempSync(join(tmpdir(), "unset-switch-"));
  writeFileSync(join(folder, "broken.json"), "[");
  writeFileSync(join(folder, "none.json"), "{}");
  try {
    for (const list of ["missing.json", "broken.json", "none.json"].map((name) => join(folder, name))) {
      expect(await ends(["on", HELLO.author, "hello", HELLO.hash, ...WHY], list)).toStartWith(
        "1 plugin-switch: not approved",
      );
      expect(await ends(["off", AUTHOR, "unlisted", ...WHY], list)).toStartWith("0 ");
    }
    expect(await rows("unlisted")).toMatchObject([{ change: 1, off: true }]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a change the table refuses, or a database that is away, is said to have failed", async () => {
  expect(await ends(["off", "not a did", "refused", ...WHY])).toStartWith("1 plugin-switch: not switched; check");
  expect(await runSwitch(["off", AUTHOR, "away", ...WHY], () => Promise.resolve(null))).toEqual({
    exit: 1,
    says: "plugin-switch: not switched; the database cannot be reached\n",
  });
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
    expect(await switchPlugin(operator, change("own", null))).toBe(1);
    expect(await switchPlugin(operator, change("own", PACKAGE))).toBe(2);
    expect(await postgres.sql(database, "SELECT DISTINCT db_user FROM app.plugin_switch WHERE plugin = 'own'")).toBe(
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

test("a change has the number after the last one, so another can always follow it", async () => {
  const connection = await postgres.connectionAs(database, "plugin_operator");
  const operator = new SQL({ adapter: "postgres", ...connection, max: 1 });
  const add = (author: string, number: number) =>
    operator`INSERT INTO app.plugin_switch (author, plugin, change, off, reason, operator)
      VALUES (${author}, 'numbered', ${number}, true, 'r', 'o')`.then(
      () => "done",
      (e: { errno?: string }) => e.errno,
    );
  try {
    for (const number of [2, 2_147_483_647]) expect(await add("did:web:a", number)).toBe("23514");
    expect(await add("did:web:a", 1)).toBe("done");
    for (const number of [1, 3, 2_147_483_647]) expect(await add("did:web:a", number)).toBe("23514");
    expect(await add("did:web:a", 2)).toBe("done");
    // Another author's plugin of that name counts on its own.
    expect(await add("did:web:b", 3)).toBe("23514");
    expect(await add("did:web:b", 1)).toBe("done");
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
    const plugin = user ?? "itself";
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
    try {
      expect(await run("off", AUTHOR, plugin)).toStartWith("2 usage:");
      expect(await run("off", AUTHOR, plugin, ...WHY)).toBe("0 off, change 1");
      expect(await run("off", AUTHOR, plugin, ...WHY)).toBe("0 already off");
      expect(await run("on", AUTHOR, plugin, PACKAGE, ...WHY)).toStartWith("1 plugin-switch: not approved");
      expect(await run("off", "not a did", plugin, ...WHY)).toStartWith("1 plugin-switch: not switched");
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

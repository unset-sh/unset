// The PDS part of the staging reset (README.md): takes unset's own spaces out of every account of a stopped PDS. It runs
// inside the PDS's own image, on its data volume, and deletes with the PDS's own code (@atproto/pds 0.6.0,
// actor-store/space/transactor.js `deleteSpace` and `clearRecords`), as com.atproto.space.deleteSpace does for a member.
// No member's sign-in is used and no account is changed otherwise.
//
// A private space with a copy of the member's chat keys stays, and in it only that copy: chat data is not the reset's.
// Communities' spaces, other apps' spaces and all public records stay.
//
// node reset-spaces.ts [--run] < DIDs of unset's members, one a line. Prints numbers only. Exit 1 when an account fails.

/** What this uses of the PDS's own code, which is no dependency of ours: it is found in the image this runs in. */
type Rows<T> = {
  select(columns: string | readonly string[]): Rows<T>;
  where(column: string, is: string, value: unknown): Rows<T>;
  execute(): Promise<T[]>;
};
type Table = { selectFrom<T>(table: string): Rows<T> };
type Store = {
  readonly space: {
    readonly db: { readonly db: Table };
    deleteSpace(uri: string): Promise<void>;
    clearRecords(uri: string, keep: readonly string[]): Promise<unknown>;
  };
};
type Context = {
  readonly accountManager: { readonly db: { readonly db: Table } };
  readonly actorStore: {
    exists(did: string): Promise<boolean>;
    read<T>(did: string, work: (store: Store) => Promise<T>): Promise<T>;
    transact<T>(did: string, work: (store: Store) => Promise<T>): Promise<T>;
  };
  readonly backgroundQueue: { processAll(): Promise<void> };
};
const PDS: string = "@atproto/pds";
const { AppContext } = (await import(PDS)) as { AppContext: { fromEnv(): Promise<Context> } };

const PRIVATE = "sh.unset.space.private";
const OURS = [
  PRIVATE,
  "sh.unset.space.inbox",
  "sh.unset.space.followers",
  "sh.unset.space.friends",
  "sh.unset.space.chosen",
];
const CHAT_KEYS = "sh.unset.chat.keyBackup";

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--run")) {
  process.stderr.write("spaces: usage: reset-spaces.ts [--run]\n");
  process.exit(2);
}
const run = args.includes("--run");

let input = "";
for await (const chunk of process.stdin) input += String(chunk);
const members = new Set(
  input
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean),
);

const ctx = await AppContext.fromEnv();
const counts = { accounts: 0, spaces: 0, records: 0, "chat key copies kept": 0, failed: 0 };
let twice = 0;
const actors = await ctx.accountManager.db.db.selectFrom<{ did: string }>("actor").select("did").execute();
for (const { did } of actors) {
  members.delete(did);
  if (!(await ctx.actorStore.exists(did))) continue;
  try {
    const work = async (store: Store) => {
      const { db } = store.space.db;
      const spaces = await db
        .selectFrom<{ uri: string; type: string }>("space")
        .select(["uri", "type"])
        .where("type", "in", OURS)
        .where("deletedAt", "is", null)
        .execute();
      const found = { spaces: spaces.length, records: 0, copies: 0 };
      for (const { uri, type } of spaces) {
        const records = await db
          .selectFrom<{ collection: string }>("space_record")
          .select("collection")
          .where("space", "=", uri)
          .execute();
        const copies = type === PRIVATE ? records.filter(({ collection }) => collection === CHAT_KEYS).length : 0;
        found.records += records.length - copies;
        found.copies += copies;
        if (!run) continue;
        if (copies > 0) await store.space.clearRecords(uri, [CHAT_KEYS]);
        else await store.space.deleteSpace(uri);
      }
      return found;
    };
    const found = await (run ? ctx.actorStore.transact(did, work) : ctx.actorStore.read(did, work));
    if (found.spaces > 0) counts.accounts += 1;
    counts.spaces += found.spaces;
    counts.records += found.records;
    counts["chat key copies kept"] += found.copies;
    if (found.copies > 1) twice += 1;
  } catch (error) {
    // The error's name only: its message can name the account.
    process.stderr.write(`spaces: one account failed (${error instanceof Error ? error.name : "error"})\n`);
    counts.failed += 1;
  }
}
// The files of deleted pictures go after each commit.
await ctx.backgroundQueue.processAll();

const say = (line: string) => void process.stdout.write(`${line}\n`);
for (const [name, count] of Object.entries(counts)) say(`spaces: ${name}: ${count}`);
// These keep two private spaces, which a sign-in does not sort out: look at them by hand.
say(`spaces: accounts with more than one chat key copy: ${twice}`);
// Their spaces are on a server this reset does not reach.
say(`spaces: members whose account is on another server: ${members.size}`);
say(run ? "spaces: done" : "spaces: dry run, nothing changed");
process.exit(counts.failed > 0 ? 1 : 0);

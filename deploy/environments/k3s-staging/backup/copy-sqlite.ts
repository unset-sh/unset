// Copies every SQLite database below a volume to another folder, each as it stands at one moment, while its service
// goes on writing: `bun copy-sqlite.ts <volume> <copies>`. Kubernetes cannot pause a container as Compose's backup does,
// and a file copied during a write can be torn. VACUUM INTO reads in one transaction, with what the write-ahead log
// holds (https://www.sqlite.org/lang_vacuum.html#vacuuminto). restic saves the copies, and every other file from the
// volume itself, afterwards: a record copied before its picture then finds it, where the other order could miss it.
// Its volume is not mounted read-only: SQLite can open a database with a write-ahead log only where it may make the
// `-shm` file beside it (https://www.sqlite.org/wal.html#read_only_databases). It opens every one read-only.
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

/** The endings app/backup.yaml keeps out of the volume's own copy, so a database is never saved twice or not at all. */
const ENDINGS = /\.(sqlite|db)$/;
const BESIDE = /\.(sqlite|db)-(wal|shm|journal)$/;
const MAGIC = "SQLite format 3\0";

const [volume = "", copies = ""] = process.argv.slice(2);
let copied = 0;
for await (const path of new Bun.Glob("**/*").scan({ cwd: volume, dot: true, onlyFiles: true })) {
  if (BESIDE.test(path)) continue;
  const from = join(volume, path);
  const isDatabase =
    (await Bun.file(from)
      .slice(0, MAGIC.length)
      .text()
      .catch(() => "")) === MAGIC;
  if (!ENDINGS.test(path)) {
    if (isDatabase) throw new Error("a database whose name does not end in .sqlite or .db");
    continue;
  }
  if (!isDatabase) {
    // One that was removed since, or that its service has only just made, holds nothing yet.
    if (Bun.file(from).size === 0) continue;
    throw new Error("a file named as a database that is none, which nothing would save");
  }
  const to = join(copies, path);
  mkdirSync(dirname(to), { recursive: true });
  // An earlier try of the same pod may have left one, and VACUUM INTO writes over nothing.
  rmSync(to, { force: true });
  const database = new Database(from, { readonly: true });
  try {
    database.run("PRAGMA busy_timeout = 30000");
    database.run("VACUUM INTO ?", [to]);
  } finally {
    database.close();
  }
  copied += 1;
}
if (copied === 0) throw new Error("no database found");
process.stdout.write(`${copied} databases copied\n`);

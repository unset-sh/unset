// Whether a restic snapshot is the backup the reset may lean on (reset.sh): this stack's, from after the site was
// closed, and no older than six hours. `bun fresh-backup.ts <compose project> <when each container stopped>...` reads
// `restic snapshots --json <id>` on stdin and prints its full id, or exits 1 with the reason when it is not.
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

type Snapshot = { readonly id?: string; readonly hostname?: string; readonly time?: string };

/** Why not, or null. */
export function refusal(snapshots: unknown, project: string, stops: readonly string[], now: number): string | null {
  const [snapshot, ...more] = (Array.isArray(snapshots) ? snapshots : []) as Snapshot[];
  if (snapshot === undefined || more.length > 0) return "it names no single backup";
  if (snapshot.hostname !== project) return `it is not a backup of ${project}`;
  const made = Date.parse(snapshot.time ?? "");
  const closed = Math.max(...stops.map((stop) => Date.parse(stop)));
  if (Number.isNaN(made) || !Number.isFinite(closed)) return "it cannot be told when it was made or the site closed";
  if (made <= closed) return "it is from before the site was closed";
  if (now - made > SIX_HOURS_MS || made > now) return "it is older than six hours, or from the future";
  return null;
}

if (import.meta.main) {
  const [project = "", ...stops] = process.argv.slice(2);
  const snapshots = JSON.parse(await Bun.stdin.text()) as Snapshot[];
  const reason = refusal(snapshots, project, stops, Date.now());
  if (reason !== null) {
    process.stderr.write(`reset: refused this backup: ${reason}\n`);
    process.exit(1);
  }
  process.stdout.write(snapshots[0]?.id ?? "");
}

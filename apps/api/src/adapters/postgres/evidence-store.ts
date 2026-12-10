// Evidence packages (migration 20261210012545_evidence_package), as `backend`: it inserts a package and runs the
// retention sweep, and holds no grant that reads one back.
import type { EvidenceStore } from "../../domains/image/evidence.ts";
import type { Pool } from "./pool.ts";

export function createEvidenceStore(pool: Pool): { keep: EvidenceStore; expire(): Promise<number> } {
  return {
    async keep({ id, sealed, manifest }) {
      await pool`INSERT INTO evidence.package (id, sealed, manifest) VALUES (${id}, ${sealed}, ${manifest})`;
    },
    async expire() {
      const [row] = (await pool`SELECT evidence.expire() AS count`) as { count: number }[];
      return row?.count ?? 0;
    },
  };
}

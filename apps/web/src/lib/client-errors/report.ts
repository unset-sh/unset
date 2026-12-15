// What a browser reports about an error a page did not handle: the route id, the error's class and a status, never its message or URL.

export const REPORT_PATH = "/client-errors";
export const MAX_REPORT_BYTES = 512;
export const UNMATCHED_ROUTE = "/unmatched";

const KIND = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const STATUS = /^(0|[1-5][0-9]{2})$/;
const FIELDS = ["route", "kind", "status"] as const;

/** `status` is the page's HTTP status, or 0 for an error outside a navigation. */
export type ClientErrorReport = Readonly<{ route: string; kind: string; status: number }>;

/** The error's class name, as the server logger names one, or "Error" when that is no plain word. */
export function kindOf(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  return KIND.test(name) ? name : "Error";
}

export const reportBody = (report: ClientErrorReport): URLSearchParams =>
  new URLSearchParams({ route: report.route, kind: report.kind, status: String(report.status) });

/** The report in a form body, or undefined unless it holds exactly the three fields, each once and well formed. */
export function reportFrom(body: string, routes: ReadonlySet<string>): ClientErrorReport | undefined {
  const params = new URLSearchParams(body);
  if ([...params.keys()].length !== FIELDS.length) return undefined;
  if (!FIELDS.every((field) => params.getAll(field).length === 1)) return undefined;
  const route = params.get("route") ?? "";
  const kind = params.get("kind") ?? "";
  const status = params.get("status") ?? "";
  if (route !== UNMATCHED_ROUTE && !routes.has(route)) return undefined;
  if (!KIND.test(kind) || !STATUS.test(status)) return undefined;
  return { route, kind, status: Number(status) };
}

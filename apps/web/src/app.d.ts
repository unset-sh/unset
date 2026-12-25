// The shape of an error a page can show, and what the request gate puts on every request (hooks.server.ts).
declare global {
  namespace App {
    interface Error {
      message: string;
      reqId?: string;
    }
    interface Locals {
      /** A public load explicitly confirms content eligibility; absent means noindex. */
      searchVisible?: boolean;
      /** The request id every log line and backend call of the request carries; a page shows it with an error. */
      reqId: string;
      /** How long each named step took (timing.ts), for Server-Timing and the log line. */
      steps: import("./lib/server/timing.ts").StepTime[];
      /** The member's chat setup, asked at most once a request (setup.ts `chatSetupOf`). */
      chatSetup?: Promise<import("./lib/shell/nav.ts").ChatSetup | null>;
      /** The member's deletion state, asked at most once a request (deletion.ts `deletionStateOf`). */
      deletionState?: ReturnType<import("./lib/server/backend/accounts.ts").Accounts["deletionState"]>;
      /** Aborts at the route's deadline, or when the caller hangs up: loads and actions pass it to every call they make. */
      deadline: AbortSignal;
      /** The client's address as the edge named it, or null: unknown, a probe route, or socket mode (the peer is a proxy). */
      clientIp: import("./lib/server/http/client-ip.ts").ClientIp | null;
      /** The signed-in member, on a route whose policy reads the session; absent for a visitor. */
      member?: import("./lib/server/sign-in/session.ts").Member;
    }
    interface PageData {
      seo?: import("./lib/seo.ts").PageSeo;
      sharing?: import("./lib/seo.ts").SharingCard;
      /** Settings › Accessibility's "Hide counts" (root layout). */
      hideCounts?: boolean;
      /** The signed-in member's DID, or null when signed out (root layout). */
      ownActor?: string | null;
      /** The member this window was opened for, or null when signed out (root layout). */
      openedFor?: string | null;
      /** The page's colours and type, on a page that draws a member's page. */
      style?: import("./lib/page-style/choices.ts").PageStyle | null;
      /** The search page's query and filters, which the tab row keeps across categories. */
      query?: string;
      filters?: import("./lib/search.ts").SearchFilters | null;
      filterCapabilities?: import("./lib/search.ts").SearchCapabilities | null;
      defaultEngines?: readonly string[];
    }
  }
}

export {};

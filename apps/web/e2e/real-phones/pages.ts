// The signed-out pages both real-phone runs open on staging, and what each must show.
export const SITE = process.env["PHONE_SITE"] ?? "https://staging.unset.sh";
export const OUT = process.env["PHONE_OUT"] ?? "../../.agents/artifacts/real-phones";

export const PAGES = [
  { name: "home", path: "/" },
  { name: "explore", path: "/explore" },
  { name: "sign-in", path: "/login" },
] as const;

export const FITS_SCRIPT =
  "return { width: document.documentElement.scrollWidth, viewport: window.innerWidth, title: document.title, h1: document.querySelector('h1')?.textContent?.trim() ?? '', status: performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0 }";

export type Fit = {
  width: number;
  viewport: number;
  title: string;
  h1: string;
};

export function problems(name: string, fit: Fit): string[] {
  const found: string[] = [];
  if (fit.width > fit.viewport + 1) found.push(`${name}: page is ${fit.width}px wide in a ${fit.viewport}px viewport`);
  if (fit.status !== 200)
    found.push(`${name}: answered ${fit.status === 0 ? "with no navigation status" : fit.status}`);
  if (fit.title === "") found.push(`${name}: no document title`);
  return found;
}

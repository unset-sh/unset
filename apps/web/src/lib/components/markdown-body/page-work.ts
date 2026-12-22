// What all the texts and code of one page may cost to draw together. A page holds up to 100 cards and the server draws
// them in one go, answering nobody else meanwhile, so a limit for each card alone is not enough.
import { createContext } from "svelte";

/** One element or more of the page, in the units of read-markdown.ts. */
export const TOKEN_WORK = 4000;

/** A code block's lines, each about a kilobyte of markup. */
export const linesWork = (code: string): number => code.split("\n").length * 16_000;

/** Room for two million characters of prose, 350,000 characters dense with Markdown, or 25,000 lines of code. */
const PAGE_WORK = 400_000_000;

export class PageWork {
  #left = PAGE_WORK;

  get left(): number {
    return this.#left;
  }

  /** Whether the page has room for `work`, which it then takes up. */
  take(work: number): boolean {
    if (work > this.#left) return false;
    this.#left -= work;
    return true;
  }

  /** What `draw` gives. Its share of the page is given back when it runs again, or when `free` is called. */
  share<T>(draw: () => T): { readonly run: () => T; readonly free: () => void } {
    let taken = 0;
    const free = () => {
      this.#left += taken;
      taken = 0;
    };
    const run = () => {
      free();
      const before = this.#left;
      const drawn = draw();
      taken = before - this.#left;
      return drawn;
    };
    return { run, free };
  }
}

const [pageWork, setPageWork, hasPageWork] = createContext<PageWork>();

/** Makes everything below this component share one page's allowance; a board of cards calls it. */
export const sharePageWork = (): PageWork => setPageWork(new PageWork());

/** The page's allowance, or an own one for a text on no board. */
export const usePageWork = (): PageWork => (hasPageWork() ? pageWork() : new PageWork());

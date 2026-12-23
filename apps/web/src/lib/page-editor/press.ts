// A press in the editor: from the finger or mouse button going down until the click it makes. Whatever moves what is
// under the pointer in between takes the click away, so it waits here until the press is over.
import { flushSync } from "svelte";

/** How long after a finger lifts its mouse events, and with them the click, may still come. */
const TAP_MS = 300;

export class Press {
  #down = false;
  #waiting: (() => void)[] = [];
  #lifted: ReturnType<typeof setTimeout> | undefined;

  get down() {
    return this.#down;
  }

  /** Runs `change` now, or once the press is over. */
  after = (change: () => void) => {
    if (this.#down) this.#waiting.push(change);
    else change();
  };

  /** For pointerdown and mousedown: a tap sends its mouse events, focus among them, only after the finger lifts. */
  start = (event: MouseEvent) => {
    if (event.button !== 0) return;
    clearTimeout(this.#lifted);
    this.#down = true;
  };

  /** For pointerup: a scroll, a long press or a drag sends no mouse events after it. */
  lift = () => {
    clearTimeout(this.#lifted);
    if (this.#down) this.#lifted = setTimeout(this.end, TAP_MS);
  };

  /** For mouseup and pointercancel. The page is up to date when it returns, for the click that follows a mouseup. */
  end = () => {
    clearTimeout(this.#lifted);
    this.#down = false;
    if (this.#waiting.length === 0) return;
    const waiting = this.#waiting;
    this.#waiting = [];
    flushSync(() => {
      for (const change of waiting) change();
    });
  };
}

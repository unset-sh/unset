/**
 * Keeps a bound `value` and the editor's own document in step. Crepe takes `value` once, as its default; after
 * that, a `value` the editor did not report (Discard, a reload) is written in, and the markdown the editor reports
 * for that write is not passed back, since it is the editor's serialisation of the same text, not an edit.
 */
export class ValueSync {
  /** The markdown the editor holds, as last reported by it or written into it. */
  #shown: string;
  /** What the editor will report for the last write, until it does. */
  #echo: string | null = null;

  constructor(opened: string) {
    this.#shown = opened;
  }

  /** Whether `value` differs from what the editor holds, so it must be written in. */
  needsWrite(value: string): boolean {
    return value !== this.#shown;
  }

  /** `value` was written in, and the editor now serialises it as `serialised`. */
  wrote(value: string, serialised: string): void {
    this.#shown = value;
    this.#echo = serialised === value ? null : serialised;
  }

  /** Markdown the editor reported. The value to pass on, or null when it is the echo of the last write. */
  fromEditor(markdown: string): string | null {
    const echo = this.#echo;
    this.#echo = null;
    if (markdown === echo) return null;
    this.#shown = markdown;
    return markdown;
  }

  /**
   * Markdown read from the editor now, ahead of its own report: the value to pass on, or null when the editor holds
   * what was last passed on or written in. The echo of a write is left for that report to drop.
   */
  read(markdown: string): string | null {
    if (markdown === this.#shown || markdown === this.#echo) return null;
    this.#shown = markdown;
    return markdown;
  }
}

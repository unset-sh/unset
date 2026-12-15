// On a touch screen the phone draws its own menu (Copy, Paste, Select all) just above selected words, where Crepe's
// selection toolbar also opens, so one hides the other. Crepe 7.23.0 takes no placement for its toolbar, so after it
// places itself this moves it below the words, or above them where there is no room below.
import { computePosition, flip, offset, shift } from "@floating-ui/dom";
import type { EditorView } from "@milkdown/kit/prose/view";

const TOOLBAR = ".milkdown-toolbar";
/** Clear of the phone's own selection menu and handles: iOS and Android open them within about 56px of the words. */
const GAP = 56;

/** Keeps the toolbar under `root`'s selection while the pointer is coarse; returns what stops it. */
export function toolbarBelowOnTouch(root: HTMLElement, view: () => EditorView): () => void {
  const coarse = window.matchMedia("(pointer: coarse)");
  let placed = "";

  function place(toolbar: HTMLElement) {
    if (!coarse.matches || toolbar.dataset.show !== "true") return;
    const editor = view();
    const { from, to } = editor.state.selection;
    const start = editor.coordsAtPos(from);
    const end = editor.coordsAtPos(to);
    const reference = {
      getBoundingClientRect: () => {
        const left = Math.min(start.left, end.left);
        const right = Math.max(start.right, end.right);
        return {
          x: left,
          y: start.top,
          left,
          top: start.top,
          right,
          bottom: end.bottom,
          width: right - left,
          height: end.bottom - start.top,
        };
      },
    };
    void computePosition(reference, toolbar, {
      placement: "bottom",
      middleware: [offset(GAP), flip(), shift({ padding: 8 })],
    }).then(({ x, y }) => {
      toolbar.style.left = `${x}px`;
      toolbar.style.top = `${y}px`;
      placed = toolbar.style.cssText;
    });
  }

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const toolbar = record.target instanceof HTMLElement ? record.target.closest<HTMLElement>(TOOLBAR) : null;
      if (toolbar !== null && toolbar.style.cssText !== placed) place(toolbar);
    }
  });
  observer.observe(root, {
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "data-show"],
  });
  return () => observer.disconnect();
}

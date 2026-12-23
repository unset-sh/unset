import "@testing-library/jest-dom/vitest";
import { afterAll, vi } from "vitest";

// The words editor loads its libraries after it is on the page. A file whose last test ends first would take jsdom away
// under those imports, and the run fails with every test passed.
afterAll(() => vi.dynamicImportSettled());

// jsdom has no layout, so it lacks the two layout APIs components call: bind:clientWidth needs ResizeObserver, and
// the search palette scrolls its active option into view.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView = () => {};

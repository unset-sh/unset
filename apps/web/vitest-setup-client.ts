import "@testing-library/jest-dom/vitest";

// jsdom has no layout, so it lacks the two layout APIs components call: bind:clientWidth needs ResizeObserver, and
// the search palette scrolls its active option into view.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView = () => {};

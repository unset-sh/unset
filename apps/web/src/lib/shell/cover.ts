// Takes the page off the screen without touching it: everything in it, typed words included, is there when it comes back.

/** The page is hidden by app.css `html[data-covered]`. Returns what shows it again, where it was left. */
export function coverPage(): () => void {
  const root = document.documentElement;
  const [left, top, title] = [scrollX, scrollY, document.title];
  const focused = document.activeElement;

  const cover = document.createElement("div");
  cover.dataset["cover"] = "";
  cover.setAttribute("role", "status");
  cover.className = "grid min-h-svh place-items-center bg-background p-6 text-center text-foreground";
  cover.textContent = "Checking that you're still signed in. This page comes back with what you typed.";
  root.dataset["covered"] = "";
  document.body.append(cover);
  document.title = "unset";

  return () => {
    delete root.dataset["covered"];
    cover.remove();
    document.title = title;
    if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
    scrollTo({ left, top, behavior: "instant" });
  };
}

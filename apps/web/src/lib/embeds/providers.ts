// The sites whose players an embed card (sh.unset.card.embed) may frame, and the frame each share link becomes. Only
// these sites are ever framed: the page's frame-src names their player origins alone (`FRAME_SOURCES`), so a link to
// any other site, or a path on a known site that is not a player, stays a plain link. Each frame is the site's own
// privacy-minded player where it has one (YouTube's youtube-nocookie.com, Vimeo's `dnt=1`).

/** A frame for one share link: the site's name, as readers show it, and the player address to frame. */
export type Frame = { readonly site: string; readonly src: string };

type Provider = {
  readonly site: string;
  /** The player's origin, for the frame-src. */
  readonly origin: string;
  /** The player address for a share link on one of the site's hosts, or undefined for any other path. */
  readonly frame: (url: URL) => string | undefined;
  readonly hosts: readonly string[];
};

const YOUTUBE_ID = /^[\w-]{11}$/;
const youtube = (url: URL): string | undefined => {
  const [first, second] = url.pathname.split("/").filter((part) => part !== "");
  const id =
    url.hostname === "youtu.be"
      ? first
      : first === "watch"
        ? (url.searchParams.get("v") ?? undefined)
        : first === "shorts" || first === "embed" || first === "live"
          ? second
          : undefined;
  return id !== undefined && YOUTUBE_ID.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : undefined;
};

const vimeo = (url: URL): string | undefined => {
  const parts = url.pathname.split("/").filter((part) => part !== "");
  const id = url.hostname === "player.vimeo.com" && parts[0] === "video" ? parts[1] : parts[0];
  return id !== undefined && /^\d{1,12}$/.test(id) ? `https://player.vimeo.com/video/${id}?dnt=1` : undefined;
};

const SPOTIFY_KINDS = new Set(["track", "album", "playlist", "episode", "show", "artist"]);
const spotify = (url: URL): string | undefined => {
  const parts = url.pathname.split("/").filter((part) => part !== "" && !part.startsWith("intl-"));
  const [kind, id] = parts[0] === "embed" ? parts.slice(1) : parts;
  return kind !== undefined && SPOTIFY_KINDS.has(kind) && id !== undefined && /^[A-Za-z0-9]{22}$/.test(id)
    ? `https://open.spotify.com/embed/${kind}/${id}`
    : undefined;
};

const soundcloud = (url: URL): string | undefined => {
  const parts = url.pathname.split("/").filter((part) => part !== "");
  if (parts.length < 2 || parts.length > 3 || !parts.every((part) => /^[\w-]{1,100}$/.test(part))) return undefined;
  const track = `https://soundcloud.com/${parts.join("/")}`;
  return `https://w.soundcloud.com/player/?url=${encodeURIComponent(track)}&visual=true&show_comments=false`;
};

const codepen = (url: URL): string | undefined => {
  const [user, kind, id] = url.pathname.split("/").filter((part) => part !== "");
  return user !== undefined &&
    /^[\w-]{1,100}$/.test(user) &&
    (kind === "pen" || kind === "embed") &&
    id !== undefined &&
    /^[A-Za-z0-9]{1,20}$/.test(id)
    ? `https://codepen.io/${user}/embed/${id}?default-tab=result`
    : undefined;
};

const PROVIDERS: readonly Provider[] = [
  {
    site: "YouTube",
    origin: "https://www.youtube-nocookie.com",
    frame: youtube,
    hosts: ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "www.youtube-nocookie.com"],
  },
  {
    site: "Vimeo",
    origin: "https://player.vimeo.com",
    frame: vimeo,
    hosts: ["vimeo.com", "www.vimeo.com", "player.vimeo.com"],
  },
  { site: "Spotify", origin: "https://open.spotify.com", frame: spotify, hosts: ["open.spotify.com"] },
  {
    site: "SoundCloud",
    origin: "https://w.soundcloud.com",
    frame: soundcloud,
    hosts: ["soundcloud.com", "www.soundcloud.com", "m.soundcloud.com"],
  },
  { site: "CodePen", origin: "https://codepen.io", frame: codepen, hosts: ["codepen.io"] },
];

/** The player origins a page that shows embed cards lets frames come from. */
export const FRAME_SOURCES: readonly string[] = PROVIDERS.map((provider) => provider.origin);

/** The sites an embed card can play, for the editor to name. */
export const FRAME_SITES: readonly string[] = PROVIDERS.map((provider) => provider.site);

/** The frame for `uri`, or undefined when it is not an https share link to a player one of the known sites serves. */
export function frameOf(uri: string): Frame | undefined {
  const url = URL.parse(uri);
  if (url === null || url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return undefined;
  }
  const provider = PROVIDERS.find((each) => each.hosts.includes(url.hostname));
  const src = provider?.frame(url);
  return provider === undefined || src === undefined ? undefined : { site: provider.site, src };
}

# unset.sh rendering

How [unset.sh](https://unset.sh) looks outside the app. This package, `packages/rendering` in
[unset-sh/unset](https://github.com/unset-sh/unset), holds the templates and the renderer for everything Unset
shows on other people's screens: today the preview image a link gets when it is shared, later embeds, share cards
and the rest of the list below. It is no longer published; the versions released before stay in the registry.

The line it draws is simple: **the app decides what is shown, this toolkit decides how it looks.** The app hands
over plain data it has already decided is public. The toolkit gives back an image. It never fetches, never looks
anything up and has no opinion on who may see what.

Its package name is `@unset-sh/rendering`. Its colours, fonts and mark come from
`@unset-sh/brand`, this workspace's own `packages/brand`, and from nowhere else. A published build names the brand
version it was built with, exactly.

## What belongs here

Anything that is **drawn from supplied data** and **seen outside the app**. One template per surface, one owner
per template, one way of rendering.

| Surface                         | What it is                                                                                              | State                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Link previews                   | The 1200 x 630 image shown when a profile, post or article link is shared                               | Built: `profile`, `post`, `article` |
| Generated avatars               | A member's `ascii-framed-v1` avatar as a 512 x 512 PNG, circle or square, Light or Dark, for their PDS  | Built: `avatar`                     |
| Embeds                          | A profile badge or a post or article shown inside someone else's page, with attribution and a link back | Planned next                        |
| Share cards                     | An image a member saves and posts elsewhere, in story, square and wide sizes, usually with a QR code    | Planned                             |
| QR codes and contact cards      | A profile as a scannable code or a contact file, for print, events and phones                           | Planned                             |
| Video exports and poster frames | The mark, handle and end card on a downloaded clip, and the still shown before a video plays            | Planned                             |
| Email                           | Invites, notifications and digests as they look in an inbox                                             | Planned                             |
| Badges and buttons              | "Follow me on Unset" for personal sites, badges for READMEs                                             | Planned                             |

A planned surface gets its folder when its first template is written, not before.

## What does not belong here

| It is                                                                                                  | It lives in                                    | Why                                                                         |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------- | --------------------------------------------------------------------------- |
| A fixed asset: the logo, icons, fonts, colours, official avatars and banners, press kit, print artwork | [`packages/brand`](../brand) in this workspace | Brand files are never drawn from data                                       |
| A decision about what may be shown, to whom, or for how long                                           | [`apps/api`](../../apps/api)                   | Visibility, blocking, removal and caching need the app's data and its rules |
| An address, a route or a served file: the image URL, the embed endpoint, link-card tags in a page      | [`apps/web`](../../apps/web), with the server  | The toolkit is a library and serves nothing                                 |
| What search engines and feed readers read: page titles, structured data, sitemaps, RSS                 | [`apps/web`](../../apps/web)                   | It is data, with no look to design                                          |
| Anything that fetches, stores or logs                                                                  | Nowhere in this package                        | See [What it promises](#what-it-promises)                                   |

If a new idea is drawn from data and seen outside the app, it goes here. If it is a file that never changes with
the data, it goes in brand. Everything else stays in the app: backend and web.

## Use it

Installing from GitHub Packages needs a read-only token, even to read. Point the `@unset-sh` scope at GitHub
Packages in the consumer's `bunfig.toml` and give the token through `GITHUB_PACKAGES_TOKEN`, as this workspace's
`bunfig.toml` does. Do not use `NPM_CONFIG_TOKEN`: Bun also sends it to the default registry, so the token would reach
registry.npmjs.org (Bun 1.4.5 `docs/pm/npmrc.mdx`).

```toml
[install.scopes]
"@unset-sh" = { url = "https://npm.pkg.github.com", token = "$GITHUB_PACKAGES_TOKEN" }
```

Then install an exact version:

```sh
bun add --exact @unset-sh/rendering
```

```ts
import { renderPreview, version } from "@unset-sh/rendering";

const result = await renderPreview({
  kind: "profile",
  name: "Mika Rowan",
  handle: "mika.example",
  bio: "Designer, reader, collector of small discoveries.",
  picture: { bytes: pictureBytes, mediaType: "image/jpeg" },
});

if (result.ok) {
  // result.png is a 1200 x 630 PNG. Cache it under a hash of the input plus `version`.
} else {
  // result.reason says why. Show the default image.
}
```

The three inputs, in full, are in [`src/contract/types.ts`](src/contract/types.ts):

| Kind      | Needs                                  | May also have                                               |
| --------- | -------------------------------------- | ----------------------------------------------------------- |
| `profile` | `name`, `handle`                       | `bio`, `picture`, `eyebrow` (the small line above the name) |
| `post`    | `author.name`, `author.handle`, `text` | `author.picture`                                            |
| `article` | `author.name`, `title`                 | `excerpt`, `label` (the small line above the title)         |

Every kind takes `lang`, a language tag for shaping and line breaking. It must be a
[Unicode BCP 47 locale identifier](https://tc39.es/ecma402/#sec-language-tags) accepted by
`Intl.getCanonicalLocales`, at most 255 code units. Examples include `pt-BR`, `zh-Hant-TW` and
`en-US-u-ca-gregory-nu-latn`. Legacy tags such as `i-klingon` and `en-GB-oed`, and private-only tags such as
`x-preview`, are unsupported. Use their modern equivalents (`tlh`, `en-GB-oxendict`) where available.
The validated tag is passed to the renderer unchanged; validation does not guarantee bundled font coverage.

`renderPreview(input, { theme })` takes `"dark"` or
`"light"`; left out, each template uses the theme it was designed in (profile and article Light, post Dark).
A handle comes without its at sign.

### A generated avatar

`renderAvatar` draws the generated avatar web shows for a member with no picture, as a 512 x 512 PNG to store where
a picture is expected. The app lays it out with `@unset-sh/avatar` and hands over the result; this package does not
read DIDs.

```ts
import { avatarFor, glyphsOf } from "@unset-sh/avatar";
import { renderAvatar } from "@unset-sh/rendering";

const avatar = avatarFor(did);
const result = await renderAvatar(
  { ink: avatar.ink, shape: "circle", glyphs: glyphsOf(avatar, "circle") },
  { theme: "dark" },
);
```

It is drawn as web's `generated-avatar.svelte` draws it with brand's `data-generated-avatar` recipe: the mono family
at weight 600 on the avatar ground, symbols in the chart colour the ink names, the frame, ring and dots in the line
colour and accents in the link colour. A circle is round and a square has corners of an eighth of its side (web's
10px at 80px); outside them is transparent. Left out, the theme is Light. A glyph list `glyphsOf` could not have
laid out (more than 64 glyphs, a character it never draws, a point outside the 100 x 100 view box) is refused.

## What it promises

- **No reach.** No network connection, no environment variable, no clock, no random value, and no file except
  the ones that ship in this package and in `@unset-sh/brand`. A test replaces `fetch` and the console and
  fails if a render touches either.
- **Pictures are bytes.** There is no field that takes an address. A picture must be a JPEG, PNG or WebP file
  that starts like one and decodes.
- **Same input, same image.** Byte for byte, whatever was drawn before it.
- **It never throws.** When no image can be drawn the result names the reason and the field, never the content:

  | Reason               | Meaning                                                  |
  | -------------------- | -------------------------------------------------------- |
  | `invalid-input`      | A field is missing, empty or of the wrong type           |
  | `input-too-large`    | A text or picture is over a hard limit in `LIMITS`       |
  | `picture-unreadable` | The picture is not a JPEG, PNG or WebP file that decodes |
  | `text-not-covered`   | The text holds a character no bundled font can draw      |
  | `render-failed`      | The renderer failed or ran out of time                   |

- **Fitting is the toolkit's job.** A long name shrinks, then wraps, then is cut with an ellipsis. Other long
  text is cut after its lines. A missing picture becomes the person's initials. A missing bio leaves no gap.
- **Allowing is the app's job.** If a field should not appear, the app leaves it out.
- **Plain text only.** Line breaks, control characters, direction overrides and characters with no shape of
  their own (zero-width spaces and the like) are removed from every field.
- **Whole letters or no image.** Every letter is drawn whole, from one font. Text with a character no font
  holds, or with an accent that has no single character together with its letter, returns `text-not-covered`.
  It is never drawn with an empty box or with an accent beside its letter.

## The gallery

[`gallery/cases.ts`](gallery/cases.ts) lists every template against the inputs real data brings: no picture,
the least possible, far too much text, one unbroken word. All of it is invented. Each case's drawing is kept in
[`gallery/expected/`](gallery/expected/), and a test fails when a drawing changes, so a change to a template,
to the brand package or to the renderer shows up in the pull request as changed pictures.

```sh
bun run gallery          # draws every case into gallery/out/, with index.html to look at them
bun run gallery:update   # records the drawings as the new expected ones, on purpose
```

|                                                         |                                                                |
| ------------------------------------------------------- | -------------------------------------------------------------- |
| ![Profile preview](gallery/expected/profile-design.png) | ![Post preview](gallery/expected/post-design.png)              |
| ![Article preview](gallery/expected/article-design.png) | ![Profile with a long name](gallery/expected/profile-long.png) |

## How it is built

```
src/
├── index.ts            the only public entry: renderPreview, renderAvatar, version, the types
├── contract/           what the app can say: types, limits, and the one place input is read and checked
├── templates/          profile, post, article: one file each, plus the frame they share; and avatar
├── layout/             the small tree a template returns, and the initials for the letter avatar
├── brand.ts            the only file that reads @unset-sh/brand
├── fonts.ts            every font file, and the order each kind of text tries them in
└── render.ts           the only file that talks to the renderer
```

A template turns checked input and one theme's colours into a tree of boxes, text and images. It knows nothing
about the renderer. [`render.ts`](src/render.ts) draws that tree with [Takumi](https://takumi.kane.tw);
[`docs/renderer-trial.md`](docs/renderer-trial.md) says why Takumi, with the numbers.

`bun run check` runs the type check, the build and the tests; the root lints and formats it. Among the tests,
[`tests/boundaries.test.ts`](tests/boundaries.test.ts) holds the structure in place: only `render.ts` imports
the renderer, only `brand.ts` reads the brand package, only `fonts.ts` reads a font package, and no colour is
written anywhere in the source. [`tests/coverage.test.ts`](tests/coverage.test.ts) draws every character one at
a time and fails if one is drawn as an empty box without being reported.

## Add a template

1. Add its input type to `src/contract/types.ts` and read it in `src/contract/parse.ts`, with a limit for every
   text field.
2. Write the template in `src/templates/`, using only `frame.ts`, the tree and the colours it is given.
3. Add its cases to `gallery/cases.ts`: the designed one, the least, the longest.
4. Run `bun run gallery`, look at the drawings, then `bun run gallery:update`.
5. Open a pull request. One template per pull request.

## Releases

`@unset-sh/rendering` is no longer published
([org-0020](https://github.com/unset-sh/agent-kit/blob/main/skills/org-decisions/records/org-0020-product-apps-share-one-repository.md)
point 8): the apps in this workspace take it through `workspace:*`. The versions released from the retired
`unset-sh/rendering` repository stay in GitHub Packages.

## Not here yet

- **Text beyond Latin.** Latin text is drawn in the brand's two typefaces, Vietnamese included. A name, bio or
  post with an emoji or with Greek, Cyrillic, Arabic, Hebrew or East Asian text returns `text-not-covered` today.
- **The whole typefaces in the brand package.** The design sheet ships Space Grotesk with Western European
  letters only, so [`src/fonts.ts`](src/fonts.ts) takes the other slices of the same build from the Fontsource
  packages. They belong in `@unset-sh/brand`, and move there when the sheet ships them.
- **The same bytes on every machine.** Drawings are compared byte for byte on Linux x64, where CI runs. Other
  machines are not checked yet.
- **A truncated picture.** A JPEG cut off part-way still decodes, and is drawn with its missing part grey.
- **A published gallery site, and pushing `docs/` to the docs site.**

## Licence

GNU Affero General Public License, version 3 only (AGPL-3.0-only), see [`LICENSE`](LICENSE). Copyright (c) 2026
Alex (Undefined6799).

The fonts and the mark it draws with are not ours to license here: the brand's fonts and mark keep the licences of
[`@unset-sh/brand`](../brand/README.md#licences-and-remaining-decisions), and the font packages keep the SIL Open Font
License.

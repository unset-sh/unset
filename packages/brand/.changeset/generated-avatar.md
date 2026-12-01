---
"@unset-sh/brand": minor
---

Add the generated avatar (ascii-framed-v1, Alex, 2026-12-01, the avatar design handoff): an `--avatar-ground` token
(the sunken surface in dark, white in light) and a recipe for an inline SVG marked `data-generated-avatar`. Its ink is
one of the chart colours (`data-ink` 1 to 5), frame glyphs and dots are `data-part="frame"` in the line colour, accent
glyphs `data-part="accent"` in the link colour, and the corner follows the drawn size (`data-corner` small 3px, medium
5px, large 10px). The shadcn avatar becomes a square with 5px corners instead of a circle.

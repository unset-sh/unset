---
"@unset-sh/brand": minor
---

Add the generated avatar (ascii-framed-v1, Alex, 2026-12-01, the avatar design handoff): an `--avatar-ground` token
(the sunken surface in dark, white in light) and a recipe for an inline SVG marked `data-generated-avatar`. A person's
is a circle (`data-shape="circle"`), a community's a square (`data-shape="square"`) whose corner follows the drawn size
(`data-corner` small 3px, medium 5px, large 10px). Its ink is one of the chart colours (`data-ink` 1 to 5), frame
glyphs, the ring and dots are `data-part="frame"` in the line colour, and accent glyphs `data-part="accent"` in the
link colour.

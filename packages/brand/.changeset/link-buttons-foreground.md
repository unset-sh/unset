---
"@unset-sh/brand": patch
---

Outline and ghost buttons drawn as links (`<a>`) take the foreground colour instead of a consumer's base link colour, which failed contrast on their dark fill (4.32:1). In the components layer, so utility classes still win.

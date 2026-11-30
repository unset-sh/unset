---
"@unset-sh/brand": minor
---

Add card surfaces: a card with `data-surface="outlined"` keeps a border-coloured edge with no fill or shadow, drawn
as an outline so that forced-colours mode keeps it, and one with `data-surface="plain"` has no fill, edge or shadow. A card with neither, or `data-surface="filled"`, is unchanged.

Words selected in the markdown editor (a Milkdown `.ProseMirror` inside `data-recipes="true"`) take the selection role.
An alert's actions (`data-slot="alert-action"`) take their own column beside its title and description instead of
covering them; an alert with an icon is unchanged.

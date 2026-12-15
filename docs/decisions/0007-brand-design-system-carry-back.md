# 0007. Carry back the unset.sh design system

Status: accepted by the owner. Date: 2026-12-02. Brand decision 0003 until it moved here.

## Context

The owner's Design System (the claude.ai artifact "unset.sh", version
1796248451-3b81, built from this package at 77b1849 and polished after the
2 December Impeccable critique) is the new brand. Its values replace this
contract's; `src/contract.json` stays the one editable source.

## Decision

What came back:

- Cool graphite greys on one hue curve, and the mirrored ladder: Dark fills step
  lighter toward the text as Light fills step darker. `popover`, `accent`,
  `sidebar` and `sidebar-accent` get their own steps; `secondary`, inputs and code
  sit on `muted`; `surface-raised` is the card and `interaction-surface` is `accent`.
- The softer `primary` (ink-muted greys) with its own foreground.
- `chart-1` … `chart-5`: sea blue, clay, rose, lavender, sea green.
- Light `warning` `#986107`; code numbers in sea blue, names and types in lavender.
- 5px `radius` with controls at `radius-md` and surfaces at `radius-xl` (10px).
- Weight roles `--font-weight-light` … `--font-weight-bold`, 20 lighter in Dark.
  Never write a literal weight.
- Tabler icons at a 1.75 stroke.
- Component rules (pressed toggles on `accent`, the selected segment off its
  `muted` track, Pacific selection and caret, a 70ch stop on descriptions, the
  one-fill input group, foreground progress fills, the Dark destructive surface)
  in `src/adapters/extensions.css`.
- Tailwind's `dark` variant follows `data-theme` here, not in each consumer.

## Consequences

The artifact's README is the brand book for these rules until the guide is
rewritten.

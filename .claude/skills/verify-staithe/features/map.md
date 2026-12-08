# Map home screen

The map screen lays out a repo's system map beside its change sets. Pointing at a PR lights the components it changed. Picking a component filters the list to the change sets that touched it.

## Sub-features

- `map-layout` draws one node per map component.
- `map-hover` lights exactly the hovered PR's components and names it in the focus bar.
- `map-pick` filters the list by component and puts `component=<id>` in the URL.
- `map-escape` clears the pick.

## How to get to it (user POV)

- Open `http://127.0.0.1:<port>/?repo=staithe&days=all`, or pick `staithe` in the header's repo picker.

## Driving it with vs.mjs

Preconditions:

- A run launched at the checkout, with `vs.mjs doctor` passing.
- At least one staithe PR touches two or more components.

- **Layout.** Open `/?repo=staithe&days=all` and wait for `.node`. The node count equals the 14 components in the skill's map.
- **Hover.** Hover `.row` containing `.number` `#<n>` for the PR with the most components. The `.node.lit` ARIA labels (`<label>, <layer>`) equal that PR's components from the API, and `.focus-title` starts with `#<n>`.
- **Pick.** Click `.node[aria-label="<label>, <layer>"]` for the PR's first component. The URL gains `component=<id>`, and the `.row` count equals the API's change sets that include that component.
- **Escape.** Press Escape. No `.node[aria-pressed=true]` remains, and the row count returns to the unfiltered number.
- **Proof.** `evidence/map/1-hover-pr.png` and `2-pick-component.png`, each with a `.aria.txt` snapshot of `main`.

## Gotchas

- The default window is 30 days. The driver uses `days=all` so the page and the unbounded API list agree.
- Branches with no changed paths are hidden behind a toggle, so the row count can be lower than the API's list length. The checks compare filtered counts only.
- Move the mouse off the list before clicking a node, or the hover keeps the PR active.

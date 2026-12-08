# History tab

The history tab has one row per component, with a mark on a time axis for each change set that touched it. Hovering a mark shows a tooltip, and clicking it opens that change set's drilldown.

## Sub-features

- `history-rows` draws one row per map component, plus a row for unmapped paths.
- `history-marks` puts one mark per change set that touched the component.
- `history-tooltip` shows a tooltip on hover.
- `history-open` opens the drilldown on click, and browser back returns to the tab.
- `history-tabs` switches between Map and History.
- `history-pick` shows the filtered map after a component is picked in a drilldown opened from History.

## How to get to it (user POV)

- Click `History` in the header, or open `/?repo=staithe&view=history&days=all`.

## Driving it with vs.mjs

Preconditions:

- A run launched at the checkout, with `vs.mjs doctor` passing.

- **Rows.** Open `/?repo=staithe&view=history&days=all` and wait until the 14th `.history-row:not(.unmapped) .history-name` and a `.mark` exist. The names equal the map's labels.
- **Marks.** For the component that most change sets touched, its row's `.mark` count equals the API's change sets that include it.
- **Tooltip.** Hover an uncovered mark. `.history-tip` is visible.
- **Open.** Click that mark. `.cs-header h1` appears, and `cs` is one of that component's change sets. Go back, and the history tab shows again.
- **Tabs.** Click `fieldset.tabs button` `Map`. The map nodes show and `view=history` leaves the URL.
- **Pick.** Click `History`, click the same mark, then click the first `.mini .node.lit`. The map shows, `component` is set, and `view=history` leaves the URL.
- **Proof.** `evidence/history/1-history.png` and `2-mark-opens-drilldown.png`. The time from navigation to the first marks is the `renderMs` metric.

## Gotchas

- Marks for change sets close in time overlap. The driver clicks a mark that is on top at its own centre. A plain `.first()` can time out because a neighbour intercepts the pointer.
- Rows render before marks. Wait for the last expected row and a mark before counting.

# Change-set drilldown

A click on a change set opens its drilldown: header, mini map, files by component, commits, and each linked session's prompts with the files and diffs they changed. The URL keeps it, so reload and browser back work.

## Sub-features

- `cs-open` opens from a list row and writes `cs=<id>` to the URL.
- `cs-header` shows the PR title, which matches the API.
- `cs-sessions` shows one session block per linked session.
- `cs-mini-map` lights the change set's components.
- `cs-diff` opens a prompt's file to its diff.
- `cs-navigation` survives a reload. Escape returns to the map, and browser back reopens the drilldown.

## How to get to it (user POV)

- Click a row in the map screen's list, open `/?repo=staithe&cs=<id>`, or click a mark in the history tab.

## Driving it with vs.mjs

Preconditions:

- A run launched at the checkout, with `vs.mjs doctor` passing.
- At least one staithe PR has a linked session (`sessionCount > 0`).

- **Open.** From `/?repo=staithe&days=all`, click the `.row` for the PR with the most sessions. `.cs-header h1` appears and the URL's `cs` equals the PR id.
- **Header and sessions.** `.cs-header h1` equals the API detail's title. `.sessions .session` count equals `sessions.length` from `/api/change-sets/<id>`.
- **Mini map.** `.mini .node.lit` count equals the PR's component count.
- **Diff.** Click the first `.prompt .changes > summary`, then the first `.file > summary`. A `.diff` (or a `.no-diff` note) becomes visible.
- **Navigation.** Reload, and `.cs-header h1` is back. Press Escape, and the map shows with no `cs` in the URL. Go back, and the drilldown returns with the same `cs`.
- **Proof.** `evidence/change-set/1-drilldown.png` and `2-diff-open.png`, with ARIA snapshots of `main.drill`.

## Gotchas

- Screenshots and ARIA snapshots show real prompt text. They stay in the run's evidence folder. Never attach them to a GitHub comment.
- Quiet sessions (no prompt changed files) render as collapsed `details.session.quiet`. They still count as sessions.

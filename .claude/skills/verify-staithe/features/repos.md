# All-repos screen

With no repo selected, Staithe lists every discovered repo with its recent sessions, open PRs, branches without a PR, and latest merged PR. A click on a repo opens its map.

## Sub-features

- `repos-list` shows one row per repo in `/api/repos`, split into active and older.
- `repos-open` opens a repo's map from its name.
- `repos-crumb` returns to the list from `All repos` in the header.

## How to get to it (user POV)

- Open `http://127.0.0.1:<port>/`, or click `All repos` in the header.

## Driving it with vs.mjs

Preconditions:

- A run launched at the checkout, with `vs.mjs doctor` passing.

- **List.** Open `/` and wait for `.repo`. The `.repo` count equals the `/api/repos` length, and exactly one row has `.name` `staithe`.
- **Open.** Click the staithe `.name`. The URL has `repo=staithe`, `.picker select` reads `staithe`, and map nodes show.
- **Crumb.** Click `header .crumb`. The URL has no query and the list shows.
- **Back.** Go back. The staithe map shows again.
- **Proof.** `evidence/repos/1-repos.png`, with every row except staithe masked.

## Gotchas

- This screen names every repo on the machine, private ones included. The driver masks other rows in the screenshot, takes no ARIA snapshot, and keeps repo names out of check names and details. Keep it that way when you edit the driver.
- The count depends on the machine's agent history, so it is a metric, not a fixed number.

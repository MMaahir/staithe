# JSON API

`staithe serve` ingests every discovered repo and serves JSON on localhost. The UI is built on these routes, and a user can curl them directly.

## Sub-features

- `api-repos` lists repos with their map status (`GET /api/repos`).
- `api-change-sets` lists a repo's change sets in a time window (`GET /api/repos/:id/change-sets?from&to`).
- `api-detail` returns one change set's sessions, prompts, and edits (`GET /api/change-sets/:repo/:kind/:key`).
- `api-map` serves a repo's parsed map (`GET /api/repos/:id/map`, from `src/server/static.ts`).
- `api-events` opens a Server-Sent Events stream (`GET /api/events`, from `src/server/events.ts`).
- `api-errors` answers 400 for a bad `?from`, 404 for an unknown repo, and 405 for anything but GET.

## How to get to it (user POV)

- `curl http://127.0.0.1:<port>/api/repos` while `staithe serve` runs.

## Driving it with vs.mjs

Preconditions:

- A run launched at the checkout, with `vs.mjs doctor` passing.

- **Repos.** `GET /api/repos`. 200, and the `staithe` entry has `map.status` `ok` with a map file inside the run dir.
- **Change sets.** `GET /api/repos/staithe/change-sets?from=2020-01-01`. 200 and a non-empty list. Every id starts `staithe/`, every component is in the skill's map, and some are `pull_request`.
- **Detail.** `GET /api/change-sets/<id>` for the PR with the most sessions. Same id and title as its summary, and `sessions.length` equals its `sessionCount`.
- **Errors.** `?from=nope` answers 400, `/api/repos/no-such-repo/change-sets` answers 404, and `POST /api/repos` answers 405.
- **Map and UI.** When `src/server/static.ts` exists, `/api/repos/staithe/map` has 14 components. `/` is HTML when `ui/` exists, and otherwise a 404 that says the UI is not built.
- **Event stream.** When `src/server/events.ts` exists, `/api/events` answers `text/event-stream` and first sends `: connected`.
- **Proof.** Each response body is saved as `evidence/api/<name>.json`. Response times and counts are metrics.

## Gotchas

- `/api/repos` builds every repo's change sets, so one repo that fails to build makes the whole route answer 500. Two local branches with the same commits that are in no PR make staithe's change sets throw `a change set needs at least one timestamp`. The doctor shows it as `/api/repos answers 200` failing. See Known issues in `SKILL.md`. It is an app bug, so report it and do not work around it.
- `/api/repos` includes every discovered repo, private ones too. Never paste its body into a comment.

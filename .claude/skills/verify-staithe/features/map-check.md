# System map check

`staithe map check <repo> --map <file>` lists tracked files that no component claims or that two components claim, and rejects a map whose edges name unknown components. The skill ships a hand-written map for staithe (`staithe.map.yaml`), so no journey needs `map infer`, which calls a paid model.

## Sub-features

- `map-clean` passes the skill's map against the checkout: 0 unmapped, 0 double-claimed, exit 0.
- `map-gaps` lists each unmapped file and exits 1 when a component is missing.
- `map-invalid` fails with a readable error for an edge to an unknown component.

## How to get to it (user POV)

- `node src/cli.ts map check <repo> [--map <file>]`.

## Driving it with vs.mjs

Preconditions:

- A run launched at the checkout. Launch copies the map to `<run>/state/maps/staithe.yaml`.

- **Clean map.** Run `node src/cli.ts map check <checkout> --map <run>/state/maps/staithe.yaml`. Exit 0, and the summary reads `N tracked files, 14 components, 0 unmapped, 0 double-claimed.`
- **Missing component.** Drop the `docs` component into `<run>/state/map-without-docs.yaml` and check again. Exit 1, and stdout includes `unmapped: docs/plan.md`.
- **Broken edge.** Append `- { from: cli, to: nowhere }` to the edges in `<run>/state/map-bad-edge.yaml`. Exit 1, and stderr includes `unknown component "nowhere"`.
- **Proof.** Three transcripts in `evidence/map-check/`. The tracked file count is a metric.

## Gotchas

- Never run `map check` or `map infer` without `--map` or `--out`. The default path is `<repo>/staithe.map.yaml`, inside the user's repo.
- When a PR adds a top-level folder, the clean check fails with `unmapped:` lines. Add a glob to `staithe.map.yaml` in this skill. Do not loosen the check.

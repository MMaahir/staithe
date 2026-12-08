# Parity counts

`pnpm parity <repo>` ingests one repo with the adapters a user names and prints the index counts beside the prototype's baseline. Each adapter PR proves itself with it, and the index must treat a repeat ingest as a no-op.

## Sub-features

- `parity-empty` prints zero counts, or no rows, for a fresh index when the commit has no adapters (PR 2).
- `parity-ingest` runs `--ingest <source>` for each `src/adapters/<source>.ts` present: `git` (PR 3), `claude` (PR 4), `github` (PR 7), `codex` (PR 6), `t3` (PR 5).
- `parity-idempotent` writes nothing on a second ingest of the same sources.

## How to get to it (user POV)

- `pnpm parity <repo> --index <file> [--ingest <source>]...` from the checkout.

## Driving it with vs.mjs

Preconditions:

- A run launched at the checkout. The target repo is the main checkout of the repo under test (for example `~/Developer/staithe`), which the run records as `staitheRoot`.
- `gh` is signed in when `src/adapters/github.ts` exists.

- **First ingest.** Run `pnpm --silent parity <staitheRoot> --index <run>/state/parity.sqlite --ingest git ...` with one `--ingest` per adapter file present. Exit 0. One `ingested <source> in <ms> ms: {...}` line per source, in that order, and at least one source inserts events.
- **Count table.** The output has a `source/kind  index  baseline` header and ends with `Index: <the temp file>`.
- **Second ingest.** Run the same command again. Every source reports `inserted` 0 and `updated` 0.
- **No adapters.** At PR 2, every count in the table is 0. For staithe, which has no baseline, the table has no rows at all, and that passes.
- **Proof.** `evidence/parity/parity-1.txt` and `parity-2.txt` hold both transcripts. `result.json` records per-source timings and event counts as metrics.

## Gotchas

- The driver deletes `parity.sqlite` before each run, so a rerun measures a cold ingest.
- The `github` source calls GitHub through `gh`, so its timing includes the network. A signed-out `gh` fails this source.
- The baseline file is `scripts/baseline/wardian.json`. For staithe the baseline column shows `-`. This journey checks idempotency, not baseline parity.
- New commits or sessions in the staithe repo between the two runs can make the second ingest insert a few events. Rerun once before you call that a failure.

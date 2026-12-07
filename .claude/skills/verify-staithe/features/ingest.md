# Ingest command

`staithe ingest <repo>` reads every source (git, GitHub, t3code, Claude Code, Codex) for one repo into the index and prints one line per source with its timing and counts. With no repo it ingests every repo found in agent history.

## Sub-features

- `ingest-one` reads every source for one repo into a named index.
- `ingest-idempotent` writes nothing on a second run.

## How to get to it (user POV)

- `node src/cli.ts ingest [<repo>] [--index <file>]`.

## Driving it with vs.mjs

Preconditions:

- A run launched at the checkout.

- **First run.** Run `node src/cli.ts ingest <staitheRoot> --index <run>/state/ingest.sqlite`. Exit 0. At least five `<repo> <source> <ms> ms: N new, N updated, N unchanged, N skipped` lines, at least one with new events, and a last line ending `into <the temp file>.`
- **Second run.** Run it again. Every source reports `0 new, 0 updated`.
- **Proof.** `evidence/ingest/ingest-1.txt` and `ingest-2.txt`. Per-source timings and counts are metrics.

## Gotchas

- Without `--index` the command writes to `~/.staithe/index.sqlite`, the user's real index. The driver always passes a temp file.
- Without `<repo>` it ingests every discovered repo, private ones included. The driver always names staithe.

# CLI basics

`staithe` prints its version and a usage page, and it rejects a command it does not know with exit code 2. This exists from PR 1 on, and every later command hangs off the same entry point.

## Sub-features

- `cli-version` prints the version from `package.json`.
- `cli-help` prints usage for `--help` and for no arguments.
- `cli-unknown` exits 2 and prints usage on stderr for an unknown command.

## How to get to it (user POV)

- `node src/cli.ts --version`, `node src/cli.ts --help`, or `pnpm staithe <args>` from the checkout.

## Driving it with vs.mjs

Preconditions:

- A run launched at the checkout. No server is needed.

- **Version.** Run `node src/cli.ts --version`. Exit 0, and stdout is the `version` field of `package.json` plus a newline.
- **Help.** Run `node src/cli.ts --help`, then `node src/cli.ts`. Both exit 0 with the same text, starting `Usage: staithe`.
- **Unknown command.** Run `node src/cli.ts no-such-command`. Exit 2, empty stdout, and stderr starts with `Unknown` and includes the usage.
- **Proof.** `vs.mjs drive cli --run <run>` saves each command's transcript (command, cwd, exit code, timing, stdout, stderr) as `evidence/cli/<name>.txt`.

## Gotchas

- Before `pr-8-map`, the CLI prints `Unknown argument: <arg>`. From `pr-8-map` on, it prints `Unknown command: <args>`. The check accepts both because both start with `Unknown`.
- The command list in `--help` grows across the stack. Do not assert on it.

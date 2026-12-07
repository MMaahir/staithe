---

name: formal-index
description: Property-based check that Staithe's SQLite index converges, whatever order, batching, and repetition the events arrive in. Use when a change touches src/index/store.ts, src/index/aliases.ts, src/index/migrations.ts, src/index/transaction.ts, or keyOf and the event schemas in src/domain/events.ts, or when verifying a PR in the stack at its head.
---

# Formal check: the index converges

Ingest runs every adapter again on each pass, the watcher writes small batches while an agent works, and sources finish in any order. The index is correct only if none of that changes what readers see. `src/index/converge.test.ts` checks that against the real `openStore` with generated inputs (fast-check 4.11.0, pinned in `package.json`). `pnpm test` runs it, so CI runs it on every PR.

## The properties

The input is a set of events with distinct keys (repo, kind, and `keyOf`) plus at most one cursor value per (repo, source). The test writes the set once in a single `store.write`, then writes it again into a fresh store reordered, split into up to six batches, with each event and cursor copied one to three times. It compares the two stores.

1. **Rows and cursors converge.** `store.events` for every kind, `store.counts`, and `store.cursor` return the same thing both ways, the rows are exactly the input set, each cursor holds its given value, and writing the set once more reports every event unchanged. Harm if broken: a re-ingest or a watcher pass shows a different history, or loses a cursor and rereads or skips a source.
2. **Merged sessions converge.** `store.mergedSessions` returns the same groups, canonical ref, members, start, title, branch, and linked PRs both ways. Harm if broken: the same conversation appears under a different session, title, or PR list depending on which harness ingest read first.
3. **Unique edits converge.** `store.uniqueEdits` returns the same edits, in the same order, filed under the same merged session, with the same diff, borrowed diffs included. Harm if broken: a change set shows a different session or a different diff for the same tool call after a re-ingest.

A fourth test, marked `todo`, holds the finding below. It fails without failing the run.

## Coverage and sync commit

Last confirmed against **c405020** (`build(git): track project skills under .claude/skills`). The covered code last changed in 5557be3.

| File                                                  | What the check covers                                                                                                                                                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index/store.ts`                                  | `openStore`: `write` (upsert, unchanged detection, `changedRepos` alias refresh, cursor upsert), `events` / `readEvents` and the `selectEvents` ORDER BY, `counts`, `cursor`, `mergedSessions`, `uniqueEdits` |
| `src/index/aliases.ts`                                | `createAliases().refresh` (the `selectShared` query, grouping, canonical by `byRank`), `canonicalOf`, `mergeSessions`, `dedupeEdits` (preferred source, diff borrowing), `byRank`, `preference`               |
| `src/domain/events.ts`                                | `keyOf`, `SourceEvent` and its kinds as the generator builds them                                                                                                                                             |
| `src/index/migrations.ts`, `src/index/transaction.ts` | Only as the schema and transaction the store runs on                                                                                                                                                          |

To see whether a change touches the verified code:

```sh
git diff --stat c405020 -- src/index/store.ts src/index/aliases.ts src/index/migrations.ts src/index/transaction.ts src/domain/events.ts
```

This compares the working tree, so uncommitted edits count. Any output means the check needs another look. Run it, and if the change was intended, follow "Updating the check" before you move the sync commit. Move the sync commit forward only after you confirm that the generator and the properties still describe the code at the new commit.

## Run it

```sh
node --test src/index/converge.test.ts
```

It takes about 4 s (measured locally: 1.5 s for property 1, 0.9 s each for 2 and 3). Each property runs 1000 cases from the fixed seed 20261207, so every run checks the same cases. These variables change that:

- `STAITHE_FC_SEED=<n>` tries a different seed. Use it to search further, never to make a failure go away.
- `STAITHE_FC_RUNS=<n>` sets cases per property. `STAITHE_FC_RUNS=20000` took 64 s locally and passed.
- `STAITHE_FC_PATH`, with the seed, replays one shrunk case. A failure prints both as `{ seed: 20261207, path: "26:3:2:6:..." }`. Copy them into the command, and name the failing property:

```sh
STAITHE_FC_SEED="$seed" STAITHE_FC_PATH="$path" node --test --test-name-pattern "merged sessions" src/index/converge.test.ts
```

## Reading a failure

fast-check shrinks the input and prints it as steps: the single write of the set, then the reordered writes, each event as `kind source:nativeId in repo at hh:mm:ss`, with title, branch, session, and diff where they matter. Below that, the assertion diff shows which reader output differs.

It is a real bug when the same set gives different output for different write orders. Trace it to the first place where order leaks in. These leaks have each been caught by this check:

- a read query with an incomplete ORDER BY, so ties come back in insertion order
- an alias refresh that a write of some kind skips, so `session_aliases` keeps a stale rank
- a comparator that returns 0 for two distinct refs, so the order of the `selectShared` rows decides the canonical session, and that query has no ORDER BY

It is a modeling error when:

- `SourceEvent.parse` throws inside the generator. The schema changed, so update the generator in the test.
- The change gives two events with one key different bodies on purpose (an updated title, for example). That is last-write-wins and outside this property, which takes a set with distinct keys.
- The change makes `write` drop, merge, or rewrite events on purpose, and only the "rows are exactly the input set" assertion fails. Update that assertion to the new contract.

## Older commits in the stack

The test arrived after the code it checks, and older commits have no fast-check. To verify a PR head that predates the test, extract that commit and run this commit's test file against it. The index code needs only zod 4.6.7, which is the same across the stack.

```sh
dir=$(mktemp -d)
git archive <commit> | tar -x -C "$dir"
ln -s "$PWD/node_modules" "$dir/node_modules"
cp src/index/converge.test.ts "$dir/src/index/"
(cd "$dir" && node --test src/index/converge.test.ts)
```

Run this from a checkout that has the test and has run `pnpm install`. The test skips what the code does not have yet, and names the reason in the skip.

| Code at                                 | Applies                                                                                     | How to tell                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| before 995ac0c                          | nothing, there is no `src/index/store.ts`                                                   | the file is missing                                  |
| from 995ac0c (PR 2 index) up to 866bded | property 1 only. 2, 3, and the todo skip with "session merging arrives in PR 5"             | `grep -c mergedSessions src/index/store.ts` prints 0 |
| from 866bded (PR 5 t3) up to 5557be3    | properties 1, 2, 3. `dedupeEdits` does not borrow diffs yet, so 3 has no borrowing to check | `grep -c "diffs.get" src/index/aliases.ts` prints 0  |
| from 5557be3 (t3 diff fix) on           | properties 1, 2, 3, with borrowed diffs                                                     | `grep -c "diffs.get" src/index/aliases.ts` prints 1  |

Confirmed at 995ac0c, 5cda475, 7dc3dd5, 866bded, c0641e3, 5557be3, and c405020: every applicable property passes, and the todo fails from 866bded on.

## Updating the check

When a change to the covered code is intended:

- A new event kind or field: add it to the generator and to `kinds` in the test, with a small pool of values so that keys collide.
- A new reader derived from many rows, like `mergedSessions`: add a property that compares it across the two stores.
- A new tie-break or ordering: make sure the generator can produce the tie. The pools use three timestamps one second apart and three session ids so that equal starts are common.

Then show that the check can still fail. Apply one of these scratch changes, run the test, and see the named properties fail. Then undo the scratch change and run the test again to see it pass:

| Scratch change                                                                                       | Fails                                                                                                                   |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `selectEvents` in store.ts: `ORDER BY at` instead of `ORDER BY at, source, native_id`                | 1, 2, 3                                                                                                                 |
| `selectEvents`: `ORDER BY at, native_id`                                                             | 1, 2, 3. The shrunk case for 3 is a t3 edit with no diff that borrows claude's or codex's diff depending on write order |
| `write`: refresh aliases only when `event.kind === "edit"`                                           | 2, 3                                                                                                                    |
| `byRank` in aliases.ts: last tie-break `0` instead of `a.ref.nativeId.localeCompare(b.ref.nativeId)` | 2, 3                                                                                                                    |

## Finding against the current code

`byRank` breaks ties with `localeCompare`, and `localeCompare` returns 0 for distinct strings that are canonically equivalent in Unicode, such as `"s\u00e9"` and `"se\u0301"`, or that differ by an ignorable code point, such as `"a"` and `"a\u0000"`. Counterexample, all edits in `/work/app` at 09:00:00 with no diff and no session events:

1. `store.write([t3:toolu_1 in t3:"s\u00e9", t3:toolu_3 in t3:"se\u0301", codex:toolu_1 in codex:s3, codex:toolu_3 in codex:s3, claude:toolu_1 in claude:c1])` files both unique edits under `t3:"se\u0301"`.
2. The same five edits with `codex:toolu_1` written last file both under `t3:"s\u00e9"`.

The two t3 sessions join one group through codex:s3. They tie on source and start, `byRank` calls their ids equal, and `refresh` keeps the one that `selectShared` returns first. That query has no ORDER BY, so the winner follows write order. The adapters' session ids are ASCII UUIDs, so today's sources probably never produce this (inferred, not measured). The generator draws ASCII ids, so the three properties pass. The `todo` test reproduces it. When a fix lands, the todo test passes. Remove its `todo` option then.

## What the check does not cover

- Every input up to a bound, not every input. The bounds are two repos (most events in one), agent events from t3, claude, and codex only, three session ids, four tool call ids, two prompt ids, three timestamps, at most 40 distinct events (about 19 on average), at most four cursors, and 1000 cases per property.
- Two writes of one key with different bodies. The last write wins, and the order matters by design.
- Cursor monotonicity across passes. Each (repo, source) gets one value per case.
- Concurrent writers, crashes inside a transaction, and file-backed stores. The test uses `:memory:` and writes one at a time.
- Whether the merge is right. The properties check that `mergedSessions` and `uniqueEdits` do not depend on write order, not that they pick the right session or diff. `src/index/aliases.test.ts` covers that with examples.
- Adapters, `ingest`, `watch`, and anything that reads the store above `src/index`.

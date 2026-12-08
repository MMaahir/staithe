------------------------------- MODULE Mutants -------------------------------
(***************************************************************************)
(* Broken variants of the code, each swapped in by a mutant-*.cfg file.    *)
(* They show that the check fails when the code it guards breaks.          *)
(***************************************************************************)
EXTENDS LiveRefresh

\* src/watch.ts track: `.finally(() => { running = null; })` with no
\* schedule(), so changes that arrived during the read wait for a new event.
NoScheduleAfterRead == timer

\* src/adapters/claude.ts read: the cursor stores a stat taken after
\* readTranscript instead of before it.
StampAfterRead(r) == file[r]

\* src/watch.ts watchSources: the watchers start after the startup read, as
\* they did when `serve` called watchSources last.
WatchedAfterStart == FALSE

\* src/watch.ts rootOf: a folder outside any repo is cached as null, so a
\* later `git init` there goes unseen.
CachedNull == "null"

\* src/watch.ts track: what a read failed on is dropped instead of retried.
NotRetried(f) == NoChanges

=============================================================================

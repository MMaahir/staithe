----------------------------- MODULE LiveRefresh -----------------------------
(***************************************************************************)
(* Live refresh in Staithe: src/watch.ts watchSources registers watchers,  *)
(* reads every repo once for `staithe serve`, then reads each burst of     *)
(* writes into the index and tells open pages over /api/events. One step   *)
(* here is one stretch of code that runs without an await, or one instant  *)
(* at which a read sees a file. Agents are other processes, so their       *)
(* writes can land between any two steps.                                  *)
(*                                                                         *)
(* Each counter counts writes. A source and its copy in the index match    *)
(* when the index holds every write the source has had.                    *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS
    Known,            \* repos discoverRepos finds when `serve` starts
    New,              \* repos an agent first works in after that
    MaxWrites,        \* agent writes in one behavior, GitInit's line aside
    MaxFailures,      \* adapter reads that throw (0: every read succeeds)
    StartAtServe,     \* TRUE: start at the startup read that `serve` waits for
    NewRepoNeedsInit  \* TRUE: a New folder becomes a git repo after its first line

Repos == Known \cup New
Sources == {"git", "t3", "claude"}
NoChanges == [claude |-> {}, git |-> {}, all |-> {}]
Events == {[w |-> s, r |-> r] : s \in {"claude", "git"}, r \in Repos}
              \cup {[w |-> "t3", r |-> "*"]}

VARIABLES
    \* What agents write.
    file,        \* lines in each repo's Claude Code transcript (Codex: same shape)
    commits,     \* commits on each repo's branches
    refs,        \* moves of each repo's refs; a commit moves one
    t3db,        \* writes to each repo's rows in the t3code database
    isRepo,      \* mainRepoRoot(folder) is not null
    writes,      \* agent writes so far
    \* src/index/store.ts
    idx,         \* idx[r][s]: the writes of source s that the index holds for r
    cursor,      \* the claude cursor: the transcript stamp it stores
    \* The server: Context in src/server/routes.ts, and the open pages.
    known,       \* roots in context.repos
    ctxRefs,     \* refs in context.repos, as of the last readRefs
    stale,       \* repos whose state changed with no message to their pages yet
    \* src/watch.ts watchSources
    watching,    \* the Claude Code, Codex and t3code watchers are registered
    gitWatched,  \* repos that watchRepo(root) watches
    pending,     \* fs events written but not yet delivered to a watch callback
    changes,     \* `changes`
    timer,       \* `timer !== null`
    retry,       \* `retry`: Changes waiting for retryTimer, which is armed
                 \* while it is not empty
    phase,       \* the startup step, "idle", or the stage of read()
    batch,       \* the Changes that read(batch) works on
    claudeRoots, \* the claudeRoots cache entry for each repo's project folder
    found,       \* `found` in read()
    todo,        \* the ingest steps each repo has left
    seen,        \* what the adapter that is running for each repo read
    stamp,       \* the stat the claude adapter took for each repo
    changed,     \* repos that read() will send a `repo` message for
    failures,    \* adapter reads that threw
    failed       \* what the running read will return to read again

world   == <<file, commits, refs, t3db, isRepo, writes>>
store   == <<idx, cursor>>
server  == <<known, ctxRefs, stale>>
watcher == <<watching, gitWatched, pending, changes, timer, retry>>
reader  == <<phase, batch, claudeRoots, found, todo, seen, stamp, changed, failures, failed>>
vars    == <<world, store, server, watcher, reader>>

\* `running !== null` in watch.ts flush. The startup read counts as one.
Running == phase \in {"startIngest", "route", "load", "ingest"}

\* watchSources registers its watchers before the startup read.
WatchedAtStart == TRUE

\* rootOf in watch.ts keeps no entry for a folder outside any repo.
NotARepo == "unset"
Ingesting == phase \in {"startIngest", "ingest"}

\* ingest() runs the adapters of defaultAdapters() in order (git, github, t3,
\* claude, codex), each as adapter.read then store.write. read() then calls
\* readRefs for a repo whose git source it read.
Steps(srcs, withRefs) ==
       (IF "git" \in srcs THEN <<"gitLog", "gitWrite">> ELSE <<>>)
    \o (IF "t3" \in srcs THEN <<"t3Read", "t3Write">> ELSE <<>>)
    \o (IF "claude" \in srcs THEN <<"claudeStat", "claudeRead", "claudeWrite">> ELSE <<>>)
    \o (IF withRefs /\ "git" \in srcs THEN <<"refsRead", "refsUpdate">> ELSE <<>>)

Init ==
    /\ file = [r \in Repos |-> 0]
    /\ commits = [r \in Repos |-> 0]
    /\ refs = [r \in Repos |-> 0]
    /\ t3db = [r \in Repos |-> 0]
    /\ isRepo = [r \in Repos |-> r \in Known \/ ~NewRepoNeedsInit]
    /\ writes = 0
    /\ idx = [r \in Repos |-> [s \in Sources |-> 0]]
    /\ cursor = [r \in Repos |-> 0]
    /\ known = Known
    /\ ctxRefs = [r \in Repos |-> 0]
    /\ stale = {}
    /\ pending = {}
    /\ changes = NoChanges
    /\ timer = FALSE
    /\ retry = NoChanges
    /\ batch = NoChanges
    /\ claudeRoots = [r \in Repos |-> "unset"]
    /\ found = {}
    /\ seen = [r \in Repos |-> 0]
    /\ stamp = [r \in Repos |-> 0]
    /\ changed = {}
    /\ failures = 0
    /\ failed = NoChanges
    /\ IF StartAtServe
         THEN \* watchSources registers its watchers, then runs every adapter
              \* for every root as the running read.
              /\ phase = "startIngest"
              /\ watching = WatchedAtStart
              /\ gitWatched = IF WatchedAtStart THEN Known ELSE {}
              /\ todo = [r \in Repos |->
                           IF r \in Known THEN Steps(Sources, FALSE) ELSE <<>>]
         ELSE \* watchSources has registered its watchers over an index in step.
              /\ phase = "idle"
              /\ watching = TRUE
              /\ gitWatched = Known
              /\ todo = [r \in Repos |-> <<>>]

-----------------------------------------------------------------------------
(* Agents. A write reaches a watch callback only through a watcher that    *)
(* was registered when the write landed.                                   *)

CanWrite == writes < MaxWrites

AppendLine(r) ==
    /\ CanWrite
    /\ file' = [file EXCEPT ![r] = @ + 1]
    /\ writes' = writes + 1
    /\ pending' = IF watching THEN pending \cup {[w |-> "claude", r |-> r]}
                              ELSE pending
    /\ UNCHANGED <<commits, refs, t3db, isRepo, store, server,
                   watching, gitWatched, changes, timer, retry, reader>>

Commit(r) ==
    /\ CanWrite /\ isRepo[r]
    /\ commits' = [commits EXCEPT ![r] = @ + 1]
    /\ refs' = [refs EXCEPT ![r] = @ + 1]
    /\ writes' = writes + 1
    /\ pending' = IF r \in gitWatched THEN pending \cup {[w |-> "git", r |-> r]}
                                      ELSE pending
    /\ UNCHANGED <<file, t3db, isRepo, store, server,
                   watching, gitWatched, changes, timer, retry, reader>>

\* A ref moves to a commit the index already has: a new branch, a reset, a
\* checkout.
MoveRef(r) ==
    /\ CanWrite /\ isRepo[r]
    /\ refs' = [refs EXCEPT ![r] = @ + 1]
    /\ writes' = writes + 1
    /\ pending' = IF r \in gitWatched THEN pending \cup {[w |-> "git", r |-> r]}
                                      ELSE pending
    /\ UNCHANGED <<file, commits, t3db, isRepo, store, server,
                   watching, gitWatched, changes, timer, retry, reader>>

WriteT3(r) ==
    /\ CanWrite /\ r \in Known
    /\ t3db' = [t3db EXCEPT ![r] = @ + 1]
    /\ writes' = writes + 1
    /\ pending' = IF watching THEN pending \cup {[w |-> "t3", r |-> "*"]}
                              ELSE pending
    /\ UNCHANGED <<file, commits, refs, isRepo, store, server,
                   watching, gitWatched, changes, timer, retry, reader>>

\* The agent runs `git init` in the folder it works in. The tool result is
\* one more line in its transcript.
GitInit(r) ==
    /\ r \in New /\ ~isRepo[r]
    /\ isRepo' = [isRepo EXCEPT ![r] = TRUE]
    /\ file' = [file EXCEPT ![r] = @ + 1]
    /\ pending' = IF watching THEN pending \cup {[w |-> "claude", r |-> r]}
                              ELSE pending
    /\ UNCHANGED <<commits, refs, t3db, writes, store, server,
                   watching, gitWatched, changes, timer, retry, reader>>

-----------------------------------------------------------------------------
(* src/watch.ts                                                            *)

\* schedule(): with changes waiting, (re)arm the timer. Time is not modeled:
\* an armed timer may fire at any later step, which covers every debounceMs
\* and maxWaitMs.
Schedule(ch) == timer \/ ch # NoChanges

\* The fs.watch callback: onChange adds to `changes`, then schedule().
Deliver(e) ==
    /\ e \in pending
    /\ pending' = pending \ {e}
    /\ LET ch == CASE e.w = "claude" -> [changes EXCEPT !.claude = @ \cup {e.r}]
                   [] e.w = "git"    -> [changes EXCEPT !.git = @ \cup {e.r}]
                   [] OTHER          -> [changes EXCEPT !.all = @ \cup {"t3"}]
       IN /\ changes' = ch
          /\ timer' = Schedule(ch)
    /\ UNCHANGED <<world, store, server, watching, gitWatched, retry, reader>>

\* flush(): timer = null; return while a read runs; else swap `changes` for
\* an empty set and start read(batch).
Flush ==
    /\ timer
    /\ timer' = FALSE
    /\ IF Running
         THEN UNCHANGED <<changes, phase, batch>>
         ELSE /\ batch' = changes
              /\ changes' = NoChanges
              /\ phase' = "route"
    /\ UNCHANGED <<world, store, server, watching, gitWatched, pending, retry,
                   claudeRoots, found, todo, seen, stamp, changed, failures, failed>>

\* read() up to `if (found.size > 0)`: give each changed source to the repos
\* it belongs to. claudeFolderRoots caches mainRepoRoot(cwd) per project
\* folder when it finds a root, and falls back to known repos whose slug
\* matches. A folder outside any repo stays unset. One step: each folder's
\* lookup reads only that folder's state.
Route ==
    /\ phase = "route"
    /\ LET cache == [r \in Repos |->
                       IF r \in batch.claude /\ claudeRoots[r] = "unset"
                         THEN IF isRepo[r] THEN "root" ELSE NotARepo
                         ELSE claudeRoots[r]]
           hits == {r \in batch.claude : cache[r] = "root" \/ r \in known}
           wants(r) == {s \in {"t3", "claude"} : s \in batch.all}
                       \cup (IF r \in hits THEN {"claude"} ELSE {})
                       \cup (IF r \in batch.git THEN {"git"} ELSE {})
           newRoots == (hits \cup batch.git) \ known
       IN /\ claudeRoots' = cache
          /\ found' = newRoots
          /\ todo' = [r \in Repos |->
                        IF r \in known THEN Steps(wants(r), TRUE) ELSE <<>>]
          /\ phase' = IF newRoots # {} THEN "load" ELSE "ingest"
    /\ UNCHANGED <<world, store, server, watcher, batch, seen, stamp, changed,
                   failures, failed>>

\* `context.repos = await loadRepos([...known, ...found])` reads every repo's
\* refs, then each new repo gets every source and watchRepo(root). One step:
\* a ref that moves after loadRepos reads it is either watched (a known repo)
\* or read again by the new repo's git steps.
Load ==
    /\ phase = "load"
    /\ LET roots == known \cup found
       IN /\ ctxRefs' = [r \in Repos |-> IF r \in roots THEN refs[r] ELSE ctxRefs[r]]
          /\ stale' = stale \cup found \cup {r \in known : refs[r] # ctxRefs[r]}
          /\ known' = roots
    /\ gitWatched' = gitWatched \cup found
    /\ todo' = [r \in Repos |-> IF r \in found THEN Steps(Sources, TRUE) ELSE todo[r]]
    /\ phase' = "ingest"
    /\ UNCHANGED <<world, store, watching, pending, changes, timer, retry,
                   batch, claudeRoots, found, seen, stamp, changed, failures, failed>>

-----------------------------------------------------------------------------
(* src/ingest.ts ingest and the adapters. Repos run concurrently           *)
(* (Promise.all), so steps of different repos interleave.                  *)

\* unread() in watch.ts: read a failed git source again for its repo, and
\* any other source for every known repo.
Again(c, r, src) ==
    IF src = "git" THEN [c EXCEPT !.git = @ \cup {r}]
                   ELSE [c EXCEPT !.all = @ \cup {src}]

Merge(a, b) ==
    [claude |-> a.claude \cup b.claude, git |-> a.git \cup b.git,
     all |-> a.all \cup b.all]

At(r, step) == Ingesting /\ todo[r] # <<>> /\ Head(todo[r]) = step
Advance(r) == todo' = [todo EXCEPT ![r] = Tail(@)]

\* adapter.read sees the source at one instant. It may throw instead; ingest
\* then reports the error and skips the adapter's store.write, cursor too.
\* `left` counts the adapter's steps from this one on. A throw also adds
\* the source to what read() returns, through unread() in watch.ts.
AdapterRead(r, src, value, left) ==
    /\ \/ /\ seen' = [seen EXCEPT ![r] = value]
          /\ Advance(r)
          /\ UNCHANGED <<failures, failed>>
       \/ /\ failures < MaxFailures
          /\ failures' = failures + 1
          /\ failed' = Again(failed, r, src)
          /\ todo' = [todo EXCEPT ![r] = SubSeq(@, left + 1, Len(@))]
          /\ UNCHANGED seen
    /\ UNCHANGED <<world, store, server, watcher, phase, batch, claudeRoots,
                   found, stamp, changed>>

\* store.write(events, {cursor}): events and cursor in one transaction.
\* Upserts never delete, so the index keeps the most it has read. A write
\* that inserts or updates events marks the repo for a `repo` message.
StoreWrite(r, src) ==
    LET new == seen[r] > idx[r][src]
        live == phase = "ingest"
    IN /\ idx' = [idx EXCEPT ![r][src] = IF new THEN seen[r] ELSE @]
       /\ changed' = IF new /\ live THEN changed \cup {r} ELSE changed
       /\ stale' = IF new /\ live THEN stale \cup {r} ELSE stale
       /\ seen' = [seen EXCEPT ![r] = 0]
       /\ Advance(r)

\* git adapter: `git log --branches --remotes --tags`, no cursor.
GitLog(r) == At(r, "gitLog") /\ AdapterRead(r, "git", commits[r], 2)
GitWrite(r) ==
    /\ At(r, "gitWrite")
    /\ StoreWrite(r, "git")
    /\ UNCHANGED <<world, cursor, known, ctxRefs, watcher, phase, batch,
                   claudeRoots, found, stamp, failures, failed>>

\* t3 adapter: reads the database whole, no cursor.
T3Read(r) == At(r, "t3Read") /\ AdapterRead(r, "t3", t3db[r], 2)
T3Write(r) ==
    /\ At(r, "t3Write")
    /\ StoreWrite(r, "t3")
    /\ UNCHANGED <<world, cursor, known, ctxRefs, watcher, phase, batch,
                   claudeRoots, found, stamp, failures, failed>>

\* claude adapter: fs.statSync each transcript, skip it when the stamp equals
\* the cursor's, else readTranscript; the cursor stores the stat taken before
\* the read. (Codex: stampOf, then readSessionText.)
ClaudeStat(r) ==
    /\ At(r, "claudeStat")
    /\ stamp' = [stamp EXCEPT ![r] = file[r]]
    /\ IF file[r] = cursor[r]
         THEN todo' = [todo EXCEPT ![r] = Tail(Tail(@))]
         ELSE Advance(r)
    /\ UNCHANGED <<world, store, server, watcher, phase, batch, claudeRoots,
                   found, seen, changed, failures, failed>>
ClaudeRead(r) == At(r, "claudeRead") /\ AdapterRead(r, "claude", file[r], 2)
CursorStamp(r) == stamp[r]
ClaudeWrite(r) ==
    /\ At(r, "claudeWrite")
    /\ StoreWrite(r, "claude")
    /\ cursor' = [cursor EXCEPT ![r] = CursorStamp(r)]
    /\ stamp' = [stamp EXCEPT ![r] = 0]
    /\ UNCHANGED <<world, known, ctxRefs, watcher, phase, batch, claudeRoots,
                   found, failures, failed>>

\* read(): readRefs(root), then replace the repo's refs in context.repos when
\* JSON.stringify differs (refsMoved).
RefsRead(r) ==
    /\ At(r, "refsRead")
    /\ seen' = [seen EXCEPT ![r] = refs[r]]
    /\ Advance(r)
    /\ UNCHANGED <<world, store, server, watcher, phase, batch, claudeRoots,
                   found, stamp, changed, failures, failed>>
RefsUpdate(r) ==
    /\ At(r, "refsUpdate")
    /\ IF seen[r] # ctxRefs[r]
         THEN /\ ctxRefs' = [ctxRefs EXCEPT ![r] = seen[r]]
              /\ changed' = changed \cup {r}
              /\ stale' = stale \cup {r}
         ELSE UNCHANGED <<ctxRefs, changed, stale>>
    /\ seen' = [seen EXCEPT ![r] = 0]
    /\ Advance(r)
    /\ UNCHANGED <<world, store, known, watcher, phase, batch, claudeRoots,
                   found, stamp, failures, failed>>

\* The end of read(): a `repos` message when it found repos, a `repo` message
\* for each other changed repo. Then flush's .catch and .finally run before
\* any other callback: retryLater(failed), then running = null; schedule().
\* The startup read ends the same way, through track().
ScheduleAfterRead == Schedule(changes)
\* retryLater keeps what a read failed on for the retry timer.
Retried(f) == f
Publish ==
    /\ phase = "ingest"
    /\ \A r \in Repos : todo[r] = <<>>
    /\ stale' = IF found # {} THEN {} ELSE stale \ changed
    /\ phase' = "idle"
    /\ batch' = NoChanges
    /\ found' = {}
    /\ changed' = {}
    /\ timer' = ScheduleAfterRead
    /\ retry' = Merge(retry, Retried(failed))
    /\ failed' = NoChanges
    /\ UNCHANGED <<world, store, known, ctxRefs, watching, gitWatched, pending,
                   changes, claudeRoots, todo, seen, stamp, failures>>

-----------------------------------------------------------------------------
(* The end of watchSources' startup read.                                 *)

\* `loadRepos(roots, mapsDir)` reads each repo's refs into context.repos.
\* Then the startup's .finally: running = null; schedule(). `serve` starts
\* its server once `ready` resolves, so pages that open fetch current state.
\* The watchers are already registered; Mutants.tla registers them here.
StartLoad ==
    /\ phase = "startIngest"
    /\ \A r \in Repos : todo[r] = <<>>
    /\ ctxRefs' = [r \in Repos |-> IF r \in Known THEN refs[r] ELSE ctxRefs[r]]
    /\ watching' = TRUE
    /\ gitWatched' = gitWatched \cup Known
    /\ phase' = "idle"
    /\ timer' = ScheduleAfterRead
    /\ retry' = Merge(retry, Retried(failed))
    /\ failed' = NoChanges
    /\ UNCHANGED <<world, store, known, stale, pending, changes, batch,
                   claudeRoots, found, todo, seen, stamp, changed, failures>>

\* retryTimer fires: what failed joins `changes`, then schedule(). Time is
\* not modeled, so neither is the doubling wait between retries.
Retry ==
    /\ retry # NoChanges
    /\ changes' = Merge(changes, retry)
    /\ retry' = NoChanges
    /\ timer' = Schedule(changes')
    /\ UNCHANGED <<world, store, server, watching, gitWatched, pending, reader>>

-----------------------------------------------------------------------------

AgentNext ==
    \E r \in Repos : AppendLine(r) \/ Commit(r) \/ MoveRef(r) \/ WriteT3(r)
                     \/ GitInit(r)

IngestNext ==
    \E r \in Repos :
        \/ GitLog(r) \/ GitWrite(r) \/ T3Read(r) \/ T3Write(r)
        \/ ClaudeStat(r) \/ ClaudeRead(r) \/ ClaudeWrite(r)
        \/ RefsRead(r) \/ RefsUpdate(r)

\* Everything the staithe process does. Agents may stop at any time; the
\* process keeps going while it has work.
ProcessNext ==
    \/ \E e \in Events : Deliver(e)
    \/ Flush \/ Route \/ Load \/ IngestNext \/ Publish
    \/ StartLoad \/ Retry

Next == AgentNext \/ ProcessNext

Spec == Init /\ [][Next]_vars /\ WF_vars(ProcessNext)

-----------------------------------------------------------------------------
(* Properties                                                              *)

TypeOK ==
    /\ file \in [Repos -> 0..MaxWrites + 1]
    /\ cursor \in [Repos -> 0..MaxWrites + 1]
    /\ pending \subseteq Events
    /\ phase \in {"startIngest", "idle", "route", "load", "ingest"}
    /\ known \subseteq Repos
    /\ stale \subseteq Repos
    /\ claudeRoots \in [Repos -> {"unset", "null", "root"}]

\* The stored stamp never claims a line the index lacks.
CursorNeverAhead == \A r \in Repos : cursor[r] <= idx[r]["claude"]

\* A change waiting in `changes` always has a flush coming.
ChangesScheduled == changes # NoChanges => timer \/ Running

\* A full ingest from scratch would read this repo: it is a git repo and an
\* agent has worked in it.
Discoverable(r) == isRepo[r] /\ (r \in Known \/ file[r] > 0)

Synced(r) ==
    /\ r \in known
    /\ idx[r]["claude"] = file[r]
    /\ idx[r]["git"] = commits[r]
    /\ idx[r]["t3"] = t3db[r]
    /\ ctxRefs[r] = refs[r]

Converged == (\A r \in Repos : Discoverable(r) => Synced(r)) /\ stale = {}

\* Once agents stop writing, the index and the server catch up with every
\* write and every open page is told.
LiveRefresh == <>[]Converged

=============================================================================

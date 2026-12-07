import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
	type EventKind,
	keyOf,
	RepoRoot,
	Source,
	SourceEvent,
} from "../domain/events.ts";
import { type Cursor, openStore, type Store } from "./store.ts";

// The index converges. Take a set of events with distinct keys and one cursor
// value per (repo, source). Write them in any order, split into any batches,
// with any event or cursor written up to three times. The store ends with the
// same rows, cursors, merged sessions, and unique edits as one write of the
// whole set. The verify skill is .claude/skills/formal-index/SKILL.md.
//
// A failure prints `seed` and `path`. Replay just that case with
// STAITHE_FC_SEED=<seed> STAITHE_FC_PATH=<path> node --test src/index/converge.test.ts
const seed = Number(process.env.STAITHE_FC_SEED ?? 20261207);
const replayPath = process.env.STAITHE_FC_PATH;
const params: fc.Parameters<[Case]> = {
	seed,
	numRuns: Number(process.env.STAITHE_FC_RUNS ?? 1000),
	...(replayPath === undefined ? {} : { path: replayPath }),
};

const app = RepoRoot.parse("/work/app");
const lib = RepoRoot.parse("/work/lib");
const repos = [app, lib];
const kinds: EventKind[] = [
	"session",
	"prompt",
	"edit",
	"commit",
	"pull_request",
	"issue",
];

// Small pools force the collisions that matter: shared tool call ids across
// sources, sessions with equal start times, edits with and without diffs. Most
// events land in one repo so that sessions there merge often.
const repo = fc.oneof(
	{ arbitrary: fc.constant(app), weight: 4 },
	{ arbitrary: fc.constant(lib), weight: 1 },
);
const at = fc.constantFrom(
	"2026-11-20T09:00:00Z",
	"2026-11-20T09:00:01Z",
	"2026-11-20T09:05:00Z",
);
const agent = fc.constantFrom("t3", "claude", "codex");
const sessionId = fc.constantFrom("s1", "s2", "s3");
const nullable = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: null });

const session = fc
	.record({
		repo,
		at,
		ref: fc.record({ source: agent, nativeId: sessionId }),
		title: nullable(fc.constantFrom("Fix login", "Refactor")),
		branch: nullable(fc.constantFrom("main", "feat")),
		pullRequests: fc.option(fc.subarray([1, 2]), { nil: undefined }),
	})
	.map((raw) => ({ kind: "session", ...raw }));

const edit = fc
	.record({
		repo,
		at,
		source: agent,
		call: fc.constantFrom("toolu_1", "toolu_2", "toolu_3", "toolu_4"),
		session: sessionId,
		prompt: nullable(fc.constantFrom("p1", "p2")),
		path: fc.constantFrom("src/a.ts", "README.md"),
		diff: nullable(fc.constantFrom("@@ -1 +1 @@ A", "@@ -1 +1 @@ B")),
	})
	.map(({ source, call, session, prompt, path, ...raw }) => ({
		kind: "edit",
		...raw,
		ref: { source, nativeId: call },
		session: { source, nativeId: session },
		prompt: prompt === null ? null : { source, nativeId: prompt },
		target: { kind: "repo", path },
	}));

const prompt = fc
	.record({
		repo,
		at,
		source: agent,
		id: fc.constantFrom("p1", "p2"),
		session: sessionId,
		text: fc.constantFrom("fix it", "again"),
	})
	.map(({ source, id, session, ...raw }) => ({
		kind: "prompt",
		...raw,
		ref: { source, nativeId: id },
		session: { source, nativeId: session },
	}));

const commit = fc
	.record({
		repo,
		at,
		sha: fc.constantFrom("a", "b").map((c) => c.repeat(40)),
		subject: fc.constantFrom("one", "two"),
	})
	.map((raw) => ({
		kind: "commit",
		...raw,
		parents: [],
		author: "dev",
		paths: ["src/a.ts"],
	}));

const pullRequest = fc
	.record({ repo, at, number: fc.constantFrom(1, 2) })
	.map((raw) => ({
		kind: "pull_request",
		...raw,
		title: `PR ${raw.number}`,
		state: "open",
		url: `https://github.com/o/r/pull/${raw.number}`,
		headBranch: "feat",
		baseBranch: "main",
		mergedAt: null,
		commits: [],
		paths: [],
		closes: [],
	}));

const issue = fc
	.record({ repo, at, number: fc.constantFrom(1, 2) })
	.map((raw) => ({
		kind: "issue",
		...raw,
		title: `Issue ${raw.number}`,
		state: "open",
		url: `https://github.com/o/r/issues/${raw.number}`,
	}));

const identity = (event: SourceEvent): string => {
	const { source, nativeId } = keyOf(event);
	return `${event.repo} ${event.kind} ${source}:${nativeId}`;
};

// Each copy of an event or cursor lands in one of six batches, ordered within
// its batch by `pos`.
const copies = fc.array(fc.record({ batch: fc.nat(5), pos: fc.nat(99) }), {
	minLength: 1,
	maxLength: 3,
});
type Copies = { batch: number; pos: number }[];

const events = fc.uniqueArray(
	fc.record({
		event: fc
			.oneof(
				{ arbitrary: session, weight: 3 },
				{ arbitrary: edit, weight: 6 },
				{ arbitrary: prompt, weight: 1 },
				{ arbitrary: commit, weight: 1 },
				{ arbitrary: pullRequest, weight: 1 },
				{ arbitrary: issue, weight: 1 },
			)
			.map((raw) => SourceEvent.parse(raw)),
		copies,
	}),
	{ selector: ({ event }) => identity(event), maxLength: 40, size: "max" },
);

const cursors = fc.uniqueArray(
	fc.record({
		cursor: fc.record({
			repo,
			source: fc.constantFrom(...Source.options),
			value: fc.constantFrom("c1", "c2"),
		}),
		copies,
	}),
	{
		selector: ({ cursor }) => `${cursor.repo} ${cursor.source}`,
		maxLength: 4,
	},
);

type Write = { events: SourceEvent[]; cursor?: Cursor };
// `once` is the whole set in one write, then each cursor. `writes` is the
// same set reordered, split, and repeated.
type Case = {
	events: SourceEvent[];
	cursors: Cursor[];
	once: Write[];
	writes: Write[];
};

const describe = (event: SourceEvent): string => {
	const head = `${event.kind} ${identity(event).split(" ").at(-1)} in ${event.repo} at ${event.at.slice(11, 19)}`;
	switch (event.kind) {
		case "session":
			return `${head} title=${JSON.stringify(event.title)} branch=${JSON.stringify(event.branch)}`;
		case "edit":
			return `${head} session=${event.session.source}:${event.session.nativeId} diff=${JSON.stringify(event.diff)}`;
		default:
			return head;
	}
};

const story = (writes: readonly Write[]): string =>
	writes
		.map((w, i) => {
			const cursor =
				w.cursor === undefined
					? ""
					: ` with cursor ${w.cursor.repo} ${w.cursor.source}=${w.cursor.value}`;
			const body = w.events.map((e) => `\n    ${describe(e)}`).join("");
			return `  ${i + 1}. store.write(${w.events.length} events${cursor})${body}`;
		})
		.join("\n");

const toCase = (
	placedEvents: { event: SourceEvent; copies: Copies }[],
	placedCursors: { cursor: Cursor; copies: Copies }[],
): Case => {
	const set = placedEvents.map((p) => p.event);
	const given = placedCursors.map((p) => p.cursor);
	const placed = [
		...placedEvents.flatMap(({ event, copies }) =>
			copies.map((slot) => ({ ...slot, event })),
		),
		...placedCursors.flatMap(({ cursor, copies }) =>
			copies.map((slot) => ({ ...slot, cursor })),
		),
	].sort((a, b) => a.batch - b.batch || a.pos - b.pos);
	const writes: Write[] = [];
	for (let batch = 0; batch <= 5; batch++) {
		const here = placed.filter((p) => p.batch === batch);
		const batchEvents = here.flatMap((p) => ("event" in p ? [p.event] : []));
		const [first, ...rest] = here.flatMap((p) =>
			"cursor" in p ? [p.cursor] : [],
		);
		if (batchEvents.length > 0 || first !== undefined)
			writes.push({
				events: batchEvents,
				...(first === undefined ? {} : { cursor: first }),
			});
		for (const cursor of rest) writes.push({ events: [], cursor });
	}
	const once = [
		{ events: set },
		...given.map((cursor) => ({ events: [], cursor })),
	];
	return {
		events: set,
		cursors: given,
		once,
		writes,
		[fc.toStringMethod]: () =>
			`writing the set at once\n${story(once)}\nand writing it as\n${story(writes)}\nleave different results`,
	} as Case;
};

const cases: fc.Arbitrary<Case> = fc
	.tuple(events, cursors)
	.map(([placedEvents, placedCursors]) => toCase(placedEvents, placedCursors));

const replay = (writes: readonly Write[]): Store => {
	const store = openStore({ file: ":memory:" });
	for (const { events: batch, cursor } of writes)
		store.write(batch, cursor === undefined ? {} : { cursor });
	return store;
};

const rows = (store: Store) =>
	repos.map((repo) => ({
		repo,
		events: kinds.map((kind) => store.events({ repo, kind })),
		counts: store.counts({ repo }),
		cursors: Source.options.map((source) => store.cursor({ repo, source })),
	}));

const sorted = (list: readonly SourceEvent[]) =>
	list.map((e) => JSON.stringify(e)).sort();

const merging = (() => {
	using probe = openStore({ file: ":memory:" });
	return "mergedSessions" in probe;
})();
const needsMerging = merging
	? false
	: "session merging arrives in PR 5 (feat(index): merge sessions that share tool call ids)";

test("rows and cursors converge however the events are written", () => {
	fc.assert(
		fc.property(cases, (c) => {
			using once = replay(c.once);
			using spread = replay(c.writes);
			assert.deepEqual(rows(spread), rows(once));
			for (const repo of repos) {
				assert.deepEqual(
					sorted(kinds.flatMap((kind) => spread.events({ repo, kind }))),
					sorted(c.events.filter((e) => e.repo === repo)),
				);
				for (const source of Source.options)
					assert.equal(
						spread.cursor({ repo, source }),
						c.cursors.find((k) => k.repo === repo && k.source === source)
							?.value ?? null,
					);
			}
			assert.deepEqual(spread.write(c.events), {
				inserted: 0,
				updated: 0,
				unchanged: c.events.length,
			});
		}),
		params,
	);
});

test("merged sessions converge however the events are written", {
	skip: needsMerging,
}, () => {
	fc.assert(
		fc.property(cases, (c) => {
			using once = replay(c.once);
			using spread = replay(c.writes);
			for (const repo of repos)
				assert.deepEqual(
					spread.mergedSessions({ repo }),
					once.mergedSessions({ repo }),
				);
		}),
		params,
	);
});

test("unique edits converge however the events are written", {
	skip: needsMerging,
}, () => {
	fc.assert(
		fc.property(cases, (c) => {
			using once = replay(c.once);
			using spread = replay(c.writes);
			for (const repo of repos)
				assert.deepEqual(
					spread.uniqueEdits({ repo }),
					once.uniqueEdits({ repo }),
				);
		}),
		params,
	);
});

// Finding, outside the generator's ASCII ids: byRank breaks ties with
// localeCompare, which calls "s\u00e9" and "se\u0301" equal. Two t3 sessions
// with those ids and no session event tie, so refresh keeps whichever the
// shared-edit query returns first, and that follows write order.
test("the canonical session ignores write order for canonically equivalent ids", {
	skip: needsMerging,
	todo: "finding against byRank in aliases.ts",
}, () => {
	const repo = app;
	const edit = (source: Source, call: string, session: string) =>
		SourceEvent.parse({
			kind: "edit",
			repo,
			at: "2026-11-20T09:00:00Z",
			ref: { source, nativeId: call },
			session: { source, nativeId: session },
			prompt: null,
			target: { kind: "repo", path: "src/a.ts" },
			diff: null,
		});
	const t3a = edit("t3", "toolu_1", "s\u00e9");
	const t3b = edit("t3", "toolu_3", "se\u0301");
	const codexA = edit("codex", "toolu_1", "s3");
	const codexB = edit("codex", "toolu_3", "s3");
	const claude = edit("claude", "toolu_1", "c1");
	using first = replay([{ events: [t3a, t3b, codexA, codexB, claude] }]);
	using second = replay([{ events: [t3a, t3b, codexB, claude, codexA] }]);
	assert.deepEqual(second.uniqueEdits({ repo }), first.uniqueEdits({ repo }));
});

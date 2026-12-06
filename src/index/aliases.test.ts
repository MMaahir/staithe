import assert from "node:assert/strict";
import { test } from "node:test";
import { RepoRoot, type Source, SourceEvent } from "../domain/events.ts";
import { openStore } from "./store.ts";

const repo = RepoRoot.parse("/work/demo");
const ref = (source: Source, nativeId: string) => ({ source, nativeId });

const session = (source: Source, id: string, at: string, title: string) =>
	SourceEvent.parse({
		kind: "session",
		repo,
		at,
		ref: ref(source, id),
		title,
		branch: null,
	});
const edit = (source: Source, id: string, sessionId: string, at: string) =>
	SourceEvent.parse({
		kind: "edit",
		repo,
		at,
		ref: ref(source, id),
		session: ref(source, sessionId),
		prompt: null,
		target: { kind: "repo", path: "README.md" },
		diff: null,
	});

// A t3code subagent thread whose edits Claude Code logged inside the parent's
// session. The subagent's id sorts first, so only the start time can pick the
// parent.
const events = [
	session("t3", "z-parent", "2026-11-20T09:00:00Z", "Parent thread"),
	session("t3", "a-subagent", "2026-11-20T09:05:00Z", "Subagent thread"),
	session("claude", "c-session", "2026-11-20T09:00:01Z", "Claude title"),
	session("t3", "unrelated", "2026-11-20T10:00:00Z", "Unrelated thread"),
	edit("t3", "toolu_1", "z-parent", "2026-11-20T09:01:00Z"),
	edit("t3", "toolu_2", "a-subagent", "2026-11-20T09:06:00Z"),
	edit("claude", "toolu_1", "c-session", "2026-11-20T09:01:00Z"),
	edit("claude", "toolu_2", "c-session", "2026-11-20T09:06:00Z"),
	edit("t3", "toolu_3", "unrelated", "2026-11-20T10:01:00Z"),
];

test("sessions linked through shared edits merge into the earliest preferred one", () => {
	using store = openStore({ file: ":memory:" });
	store.write(events);
	assert.deepEqual(store.mergedSessions({ repo }), [
		{
			ref: ref("t3", "z-parent"),
			members: [
				ref("t3", "z-parent"),
				ref("t3", "a-subagent"),
				ref("claude", "c-session"),
			],
			at: "2026-11-20T09:00:00.000Z",
			title: "Parent thread",
			branch: null,
			pullRequests: [],
		},
		{
			ref: ref("t3", "unrelated"),
			members: [ref("t3", "unrelated")],
			at: "2026-11-20T10:00:00.000Z",
			title: "Unrelated thread",
			branch: null,
			pullRequests: [],
		},
	]);
	assert.deepEqual(
		store
			.uniqueEdits({ repo })
			.map((e) => [e.ref.source, e.ref.nativeId, e.session.nativeId]),
		[
			["t3", "toolu_1", "z-parent"],
			["t3", "toolu_2", "z-parent"],
			["t3", "toolu_3", "unrelated"],
		],
	);
});

test("writing in either order, or twice, gives the same merge", () => {
	using forward = openStore({ file: ":memory:" });
	forward.write(events);
	using backward = openStore({ file: ":memory:" });
	backward.write(events.toReversed());
	backward.write(events);
	assert.deepEqual(
		backward.mergedSessions({ repo }),
		forward.mergedSessions({ repo }),
	);
	assert.deepEqual(
		backward.uniqueEdits({ repo }),
		forward.uniqueEdits({ repo }),
	);
});

test("a merged edit with no diff of its own takes the diff another source recorded", () => {
	using store = openStore({ file: ":memory:" });
	const withDiff = SourceEvent.parse({
		...edit("claude", "toolu_9", "c-session", "2026-11-20T09:01:00Z"),
		diff: "@@ -1 +1 @@\n-old\n+new\n",
	});
	store.write([
		session("t3", "z-parent", "2026-11-20T09:00:00Z", "Parent thread"),
		session("claude", "c-session", "2026-11-20T09:00:01Z", "Claude title"),
		edit("t3", "toolu_9", "z-parent", "2026-11-20T09:01:00Z"),
		withDiff,
	]);
	const [only] = store.uniqueEdits({ repo });
	assert.equal(only?.ref.source, "t3");
	assert.equal(only?.diff, "@@ -1 +1 @@\n-old\n+new\n");
});

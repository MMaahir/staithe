import assert from "node:assert/strict";
import { test } from "node:test";
import { examples, rawExamples } from "../../test/examples.ts";
import { keyOf, SourceEvent } from "./events.ts";

test("every event kind parses, and timestamps come out in UTC", () => {
	assert.equal(examples.length, 6);
	const session = SourceEvent.parse(rawExamples.session);
	assert.equal(session.at, "2026-11-20T09:00:00.000Z");
});

test("an unknown kind is rejected", () => {
	assert.throws(() =>
		SourceEvent.parse({ ...rawExamples.issue, kind: "ticket" }),
	);
});

test("repo roots must be absolute and normalized", () => {
	for (const repo of ["work/demo", "/work/demo/", "/work/../demo"]) {
		assert.throws(
			() => SourceEvent.parse({ ...rawExamples.issue, repo }),
			repo,
		);
	}
});

test("repo paths must be relative and stay inside the repo", () => {
	for (const path of ["/etc/passwd", "../other/file", "a/../../b", ""]) {
		const raw = { ...rawExamples.edit, target: { kind: "repo", path } };
		assert.throws(() => SourceEvent.parse(raw), path);
	}
});

test("a commit sha must be 40 lowercase hex characters", () => {
	assert.throws(() =>
		SourceEvent.parse({ ...rawExamples.commit, sha: "abc123" }),
	);
});

test("each event's key names its source and its id in that source", () => {
	const keys = examples.map(keyOf);
	assert.deepEqual(keys, [
		{ source: "claude", nativeId: "s1" },
		{ source: "claude", nativeId: "p1" },
		{ source: "claude", nativeId: "toolu_1" },
		{ source: "git", nativeId: "a".repeat(40) },
		{ source: "github", nativeId: "51" },
		{ source: "github", nativeId: "43" },
	]);
});

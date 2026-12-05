import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { examples, rawExamples, repo } from "../../test/examples.ts";
import { RepoRoot, SourceEvent } from "../domain/events.ts";
import { migrations } from "./migrations.ts";
import { IndexReadError, openStore } from "./store.ts";

const demo = RepoRoot.parse(repo);
const tempIndex = () =>
	path.join(fs.mkdtempSync(path.join(os.tmpdir(), "staithe-")), "index.sqlite");

test("writing the same events twice changes nothing the second time", () => {
	using store = openStore({ file: tempIndex() });
	assert.deepEqual(store.write(examples), {
		inserted: 6,
		updated: 0,
		unchanged: 0,
	});
	const before = store.events({ repo: demo, kind: "edit" });
	assert.deepEqual(store.write(examples), {
		inserted: 0,
		updated: 0,
		unchanged: 6,
	});
	assert.deepEqual(store.events({ repo: demo, kind: "edit" }), before);
	assert.equal(
		store.counts({ repo: demo }).reduce((sum, row) => sum + row.count, 0),
		6,
	);
});

test("a changed event updates in place", () => {
	using store = openStore({ file: tempIndex() });
	store.write(examples);
	const merged = SourceEvent.parse({
		...rawExamples.pull_request,
		state: "merged",
		mergedAt: "2026-11-21T08:00:00Z",
	});
	assert.deepEqual(store.write([merged]), {
		inserted: 0,
		updated: 1,
		unchanged: 0,
	});
	const prs = store.events({ repo: demo, kind: "pull_request" });
	assert.equal(prs.length, 1);
	assert.equal(prs[0]?.state, "merged");
});

test("events come back typed by kind and ordered by time", () => {
	using store = openStore({ file: tempIndex() });
	store.write(examples);
	const [prompt] = store.events({ repo: demo, kind: "prompt" });
	assert.equal(prompt?.text, "Block traffic to the LAN.");
	assert.deepEqual(
		store.events({ repo: RepoRoot.parse("/work/other"), kind: "prompt" }),
		[],
	);
});

test("a row that no longer parses fails with a message that names it", () => {
	const file = tempIndex();
	openStore({ file }).close();
	const raw = new DatabaseSync(file);
	raw
		.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?)")
		.run(
			repo,
			"github",
			"issue",
			"7",
			"2026-11-20T00:00:00.000Z",
			JSON.stringify({ ...rawExamples.issue, kind: "ticket" }),
		);
	raw.close();
	using store = openStore({ file });
	assert.throws(
		() => store.events({ repo: demo, kind: "issue" }),
		(error: unknown) => {
			assert.ok(error instanceof IndexReadError);
			assert.match(error.message, /\(\/work\/demo, github, issue, 7\)/);
			return true;
		},
	);
});

test("the cursor is saved with the events it covers", () => {
	using store = openStore({ file: tempIndex() });
	assert.equal(store.cursor({ repo: demo, source: "claude" }), null);
	store.write(examples, {
		cursor: { repo: demo, source: "claude", value: "offset:42" },
	});
	assert.equal(store.cursor({ repo: demo, source: "claude" }), "offset:42");
});

test("a failed write keeps neither its events nor its cursor", () => {
	using store = openStore({ file: tempIndex() });
	const broken = {
		...examples[0],
		kind: "not-a-kind",
	} as unknown as SourceEvent;
	assert.throws(() =>
		store.write([...examples, broken], {
			cursor: { repo: demo, source: "claude", value: "x" },
		}),
	);
	assert.deepEqual(store.counts({ repo: demo }), []);
	assert.equal(store.cursor({ repo: demo, source: "claude" }), null);
});

test("reopening an index at the latest schema runs no migration and keeps its data", () => {
	const file = tempIndex();
	const first = openStore({ file });
	assert.equal(first.appliedMigrations, migrations.length);
	first.write(examples);
	first.close();
	using second = openStore({ file });
	assert.equal(second.appliedMigrations, 0);
	assert.equal(second.events({ repo: demo, kind: "commit" }).length, 1);
});

test("an index from a newer Staithe is refused", () => {
	const file = tempIndex();
	const raw = new DatabaseSync(file);
	raw.exec(`PRAGMA user_version = ${migrations.length + 1}`);
	raw.close();
	assert.throws(
		() => openStore({ file }),
		new RegExp(`schema version ${migrations.length + 1},`),
	);
});

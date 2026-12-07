import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { copyClaudeFixture } from "../../test/claude-fixture.ts";
import { RepoRoot, type SourceEvent } from "../domain/events.ts";
import { openStore } from "../index/store.ts";
import { createAdapter as createClaudeAdapter } from "./claude.ts";
import { createAdapter, T3SchemaError } from "./t3.ts";

const repo = RepoRoot.parse("/work/demo");
const script = new URL("../../test/fixtures/t3/statev2.sql", import.meta.url);

// Builds the fixture database under a temp `.t3` folder. `change` runs extra
// SQL after the script, to break the schema on purpose.
function setup(change = "") {
	const t3Dir = path.join(
		fs.mkdtempSync(path.join(os.tmpdir(), "staithe-t3-")),
		".t3",
	);
	const databasePath = path.join(t3Dir, "userdata", "statev2.sqlite");
	fs.mkdirSync(path.dirname(databasePath), { recursive: true });
	const db = new DatabaseSync(databasePath);
	db.exec(fs.readFileSync(script, "utf8").replaceAll("__T3__", t3Dir));
	db.exec(change);
	db.close();
	return {
		t3Dir,
		adapter: createAdapter({ home: path.dirname(t3Dir), databasePath }),
	};
}

const ofKind = <K extends SourceEvent["kind"]>(
	events: SourceEvent[],
	kind: K,
): Extract<SourceEvent, { kind: K }>[] =>
	events.filter((e): e is Extract<SourceEvent, { kind: K }> => e.kind === kind);

const ref = (nativeId: string) => ({ source: "t3", nativeId });

test("emits the repo's threads with title, branch, and linked PRs, leaving out deleted threads", async () => {
	const { events } = await setup().adapter.read({ repo, cursor: null });
	assert.deepEqual(ofKind(events, "session"), [
		{
			kind: "session",
			repo,
			at: "2026-10-01T12:00:00.000Z",
			ref: ref("thread-keys"),
			title: "Rotate the API keys",
			branch: "t3/rotate-keys",
			pullRequests: [],
		},
		{
			kind: "session",
			repo,
			at: "2026-11-20T08:59:00.000Z",
			ref: ref("thread-firewall"),
			title: "Lock down the sandbox network",
			branch: "firewall",
			pullRequests: [51],
		},
	]);
});

test("emits user messages with text as prompts and skips notices", async () => {
	const { events, skipped } = await setup().adapter.read({
		repo,
		cursor: null,
	});
	assert.deepEqual(
		ofKind(events, "prompt").map((p) => [
			p.ref.nativeId,
			p.session.nativeId,
			p.text,
		]),
		[
			["msg-rotate", "thread-keys", "Rotate the staging keys."],
			[
				"msg-block",
				"thread-firewall",
				"Block traffic from the sandbox to the LAN.",
			],
			["msg-log", "thread-firewall", "Also log dropped packets."],
		],
	);
	// A message with no text field, and a file change with no file name.
	assert.equal(skipped, 2);
});

test("emits file changes keyed by tool call id, with worktree paths mapped to the repo", async () => {
	const { t3Dir, adapter } = setup();
	const { events } = await adapter.read({ repo, cursor: null });
	assert.deepEqual(
		ofKind(events, "edit").map((e) => ({
			id: e.ref.nativeId,
			session: e.session.nativeId,
			prompt: e.prompt?.nativeId ?? null,
			target: e.target,
			diff: e.diff,
		})),
		[
			{
				id: "call_rotate",
				session: "thread-keys",
				prompt: "msg-rotate",
				target: { kind: "repo", path: "config/keys.yml" },
				diff: null,
			},
			{
				id: "item-no-native",
				session: "thread-keys",
				prompt: "msg-rotate",
				// Another repo's worktree stays outside. The fixture sits in a
				// temp dir, so its role is scratch.
				target: {
					kind: "outside",
					absPath: path.join(t3Dir, "worktrees/other/t3-x/README.md"),
					role: "scratch",
				},
				diff: null,
			},
			{
				id: "toolu_edit",
				session: "thread-firewall",
				prompt: "msg-block",
				target: { kind: "repo", path: "ansible/roles/nftables/tasks/main.yml" },
				diff: "--- a/ansible/roles/nftables/tasks/main.yml\n+++ b/ansible/roles/nftables/tasks/main.yml\n@@ -1,2 +1,2 @@\n-- name: allow all\n-  accept: true\n+- name: drop lan\n+  drop: 10.0.0.0/8\n",
			},
			{
				id: "toolu_t3_probe",
				session: "thread-firewall",
				prompt: "msg-log",
				target: { kind: "outside", absPath: "/tmp/probe.sh", role: "scratch" },
				diff: "+nft list ruleset\n",
			},
		],
	);
});

test("fails naming the table when t3code drops one", async () => {
	const { adapter } = setup(
		"DROP TABLE orchestration_v2_projection_turn_items",
	);
	await assert.rejects(adapter.read({ repo, cursor: null }), (error) => {
		assert.ok(error instanceof T3SchemaError);
		assert.match(
			error.message,
			/has no table orchestration_v2_projection_turn_items\./,
		);
		return true;
	});
});

test("fails naming the column when t3code renames one", async () => {
	const { adapter } = setup(
		"ALTER TABLE orchestration_v2_projection_messages RENAME COLUMN run_id TO turn_id",
	);
	await assert.rejects(adapter.read({ repo, cursor: null }), (error) => {
		assert.ok(error instanceof T3SchemaError);
		assert.match(
			error.message,
			/table orchestration_v2_projection_messages .* has no column run_id\./,
		);
		return true;
	});
});

test("reads nothing when t3code is not installed", async () => {
	const adapter = createAdapter({
		databasePath: path.join(os.tmpdir(), "no-such-t3", "statev2.sqlite"),
	});
	assert.deepEqual(await adapter.read({ repo, cursor: null }), {
		events: [],
		cursor: null,
		skipped: 0,
	});
});

test("a t3code thread and a Claude Code session that share a tool call id merge into one session with one copy of that edit", async () => {
	const { projectsDir } = copyClaudeFixture();
	using store = openStore({ file: ":memory:" });
	for (const adapter of [
		createClaudeAdapter({ projectsDir }),
		setup().adapter,
	]) {
		store.write((await adapter.read({ repo, cursor: null })).events);
	}

	const merged = store
		.mergedSessions({ repo })
		.find((s) => s.members.length > 1);
	assert.deepEqual(merged, {
		ref: ref("thread-firewall"),
		members: [
			ref("thread-firewall"),
			{ source: "claude", nativeId: "session-one" },
		],
		at: "2026-11-20T08:59:00.000Z",
		title: "Lock down the sandbox network",
		branch: "firewall",
		pullRequests: [51],
	});
	assert.equal(store.mergedSessions({ repo }).length, 3);

	const edits = store.uniqueEdits({ repo });
	const shared = edits.filter((e) => e.ref.nativeId === "toolu_edit");
	assert.deepEqual(
		shared.map((e) => [e.ref.source, e.session.nativeId]),
		[["t3", "thread-firewall"]],
	);
	// An edit only Claude Code saw is filed under the merged session too.
	assert.deepEqual(
		edits.find((e) => e.ref.nativeId === "toolu_write")?.session,
		ref("thread-firewall"),
	);

	// The raw events from both sources stay in the index.
	const raw = store
		.events({ repo, kind: "edit" })
		.filter((e) => e.ref.nativeId === "toolu_edit");
	assert.deepEqual(raw.map((e) => e.ref.source).sort(), ["claude", "t3"]);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { copyClaudeFixture } from "../../test/claude-fixture.ts";
import { keyOf, RepoRoot, type SourceEvent } from "../domain/events.ts";
import { createAdapter } from "./claude.ts";

const repo = RepoRoot.parse("/work/demo");

function setup() {
	const { claudeDir, projectsDir } = copyClaudeFixture();
	return { claudeDir, projectsDir, adapter: createAdapter({ projectsDir }) };
}

const ofKind = <K extends SourceEvent["kind"]>(
	events: SourceEvent[],
	kind: K,
): Extract<SourceEvent, { kind: K }>[] =>
	events.filter((e): e is Extract<SourceEvent, { kind: K }> => e.kind === kind);

const ref = (nativeId: string) => ({ source: "claude", nativeId });

test("emits one session per top-level transcript, with title and branch", async () => {
	const { adapter } = setup();
	const { events } = await adapter.read({ repo, cursor: null });
	assert.deepEqual(ofKind(events, "session"), [
		{
			kind: "session",
			repo,
			at: "2026-11-20T09:00:00.000Z",
			ref: ref("session-one"),
			title: "Lock down the sandbox network",
			branch: "firewall",
		},
		{
			kind: "session",
			repo,
			at: "2026-11-21T08:00:00.000Z",
			ref: ref("session-two"),
			title: null,
			branch: null,
		},
	]);
});

test("emits real user prompts and keeps slash commands as name plus args", async () => {
	const { adapter } = setup();
	const { events } = await adapter.read({ repo, cursor: null });
	assert.deepEqual(
		ofKind(events, "prompt").map((p) => [
			p.ref.nativeId,
			p.session.nativeId,
			p.text,
		]),
		[
			["p1", "session-one", "Block traffic from the sandbox to the LAN."],
			["p2", "session-one", "/review the nftables role"],
			["p3", "session-one", "Also log dropped packets."],
			["p4", "session-two", "What does the firewall role do?"],
		],
	);
});

test("emits edits in the repo with their prompt and a diff", async () => {
	const { adapter } = setup();
	const { events } = await adapter.read({ repo, cursor: null });
	const repoEdits = ofKind(events, "edit").filter(
		(e) => e.target.kind === "repo",
	);
	assert.deepEqual(
		repoEdits.map((e) => ({
			id: e.ref.nativeId,
			at: e.at,
			prompt: e.prompt?.nativeId ?? null,
			target: e.target,
			diff: e.diff,
		})),
		[
			{
				id: "toolu_edit",
				at: "2026-11-20T09:04:00.000Z",
				prompt: "p1",
				target: { kind: "repo", path: "ansible/roles/nftables/tasks/main.yml" },
				diff: "@@\n-- name: allow all\n-  accept: true\n+- name: drop lan\n+  drop: 10.0.0.0/8",
			},
			{
				id: "toolu_write",
				at: "2026-11-20T09:06:00.000Z",
				prompt: "p1",
				target: { kind: "repo", path: "docs/firewall.md" },
				diff: "@@\n+# Firewall\n+\n+Drop LAN traffic.",
			},
			{
				id: "toolu_multi",
				at: "2026-11-20T09:16:00.000Z",
				prompt: "p3",
				target: { kind: "repo", path: "ansible/roles/nftables/tasks/main.yml" },
				diff: "@@\n-drop: 10.0.0.0/8\n+drop: 10.0.0.0/8\n+  log: true\n@@\n-- name: drop lan\n+- name: drop and log lan",
			},
			{
				id: "toolu_nb",
				at: "2026-11-20T09:16:00.000Z",
				prompt: "p3",
				target: { kind: "repo", path: "notebooks/traffic.ipynb" },
				diff: null,
			},
			{
				id: "toolu_sub_edit",
				at: "2026-11-20T09:21:00.000Z",
				prompt: null,
				target: {
					kind: "repo",
					path: "ansible/roles/nftables/templates/rules.j2",
				},
				diff: "@@\n-accept\n+drop",
			},
		],
	);
});

test("classifies edits outside the repo by role", async () => {
	const { adapter, claudeDir } = setup();
	const { events } = await adapter.read({ repo, cursor: null });
	const outside = ofKind(events, "edit").flatMap((e) =>
		e.target.kind === "outside"
			? [[e.ref.nativeId, e.target.role, e.target.absPath]]
			: [],
	);
	assert.deepEqual(outside, [
		[
			"toolu_memory",
			"memory",
			path.join(claudeDir, "projects/-work-demo/memory/MEMORY.md"),
		],
		["toolu_plan_dir", "plan", path.join(claudeDir, "plans/quiet-river.md")],
		["toolu_plan_name", "plan", "/home/dev/notes/rollout-plan.md"],
		["toolu_tmp", "scratch", "/tmp/probe.sh"],
		["toolu_private_tmp", "scratch", "/private/tmp/probe.sh"],
		["toolu_var_folders", "scratch", "/var/folders/xy/T/out.txt"],
		["toolu_other", "other", "/home/dev/notes/explanation.md"],
	]);
});

test("puts subagent edits under the parent session, not a session of their own", async () => {
	const { adapter } = setup();
	const { events } = await adapter.read({ repo, cursor: null });
	const sub = ofKind(events, "edit").find(
		(e) => e.ref.nativeId === "toolu_sub_edit",
	);
	assert.deepEqual(sub?.session, ref("session-one"));
	assert.equal(sub?.prompt, null);
	assert.equal(
		ofKind(events, "prompt").some((p) => p.ref.nativeId === "sub-p1"),
		false,
	);
	assert.equal(ofKind(events, "session").length, 2);
});

test("skips and counts malformed lines without stopping the read", async () => {
	const { adapter } = setup();
	const { events, skipped } = await adapter.read({ repo, cursor: null });
	// A truncated line, a line with no type, and an Edit with no new_string.
	assert.equal(skipped, 3);
	assert.ok(ofKind(events, "prompt").some((e) => e.ref.nativeId === "p3"));
});

test("a second read with the cursor returns nothing until a file changes", async () => {
	const { adapter, projectsDir } = setup();
	const first = await adapter.read({ repo, cursor: null });
	const second = await adapter.read({ repo, cursor: first.cursor });
	assert.deepEqual(second, { events: [], cursor: first.cursor, skipped: 0 });

	fs.appendFileSync(
		path.join(projectsDir, "-work-demo", "session-two.jsonl"),
		`${JSON.stringify({ type: "user", uuid: "p5", timestamp: "2026-11-21T08:05:00Z", message: { content: "And the egress rule?" } })}\n`,
	);
	const third = await adapter.read({ repo, cursor: second.cursor });
	assert.deepEqual(
		third.events.map((e) => [e.kind, keyOf(e).nativeId]),
		[
			["session", "session-two"],
			["prompt", "p4"],
			["prompt", "p5"],
		],
	);
});

test("reads nothing for a repo with no Claude Code history", async () => {
	const { adapter } = setup();
	const result = await adapter.read({
		repo: RepoRoot.parse("/work/elsewhere"),
		cursor: null,
	});
	assert.deepEqual(result, { events: [], cursor: "{}", skipped: 0 });
});

// A home and a git that list one live worktree, `/work/demo-feature`. The
// fixture also holds a removed t3code worktree of this repo and one of
// `demo-web`, whose project folder name starts the same way.
const withWorktrees = {
	home: "/home/dev",
	git: async () => "worktree /work/demo\n\nworktree /work/demo-feature\n",
};

test("reads sessions from live and removed worktrees and files their edits under the repo", async () => {
	const { projectsDir } = copyClaudeFixture();
	const adapter = createAdapter({ projectsDir, ...withWorktrees });
	const { events } = await adapter.read({ repo, cursor: null });
	assert.deepEqual(
		ofKind(events, "session").map((s) => [s.ref.nativeId, s.branch]),
		[
			["session-gone", "t3/gone"],
			["session-one", "firewall"],
			["session-two", null],
			["session-live", "feature/routes"],
		],
	);
	const edits = new Map(
		ofKind(events, "edit").map((e) => [e.ref.nativeId, e.target]),
	);
	assert.deepEqual(edits.get("toolu_live_write"), {
		kind: "repo",
		path: "docs/routes.md",
	});
	assert.deepEqual(edits.get("toolu_gone_write"), {
		kind: "repo",
		path: "ansible/requirements.yml",
	});
	assert.deepEqual(edits.get("toolu_gone_sibling"), {
		kind: "outside",
		absPath: "/home/dev/.t3/worktrees/demo-web/t3-other/index.html",
		role: "other",
	});
});

test("keeps a session in the repo's own folder that ran under the repo's old name", async () => {
	const { projectsDir } = copyClaudeFixture();
	fs.writeFileSync(
		path.join(projectsDir, "-work-demo", "session-renamed.jsonl"),
		`${JSON.stringify({ type: "user", uuid: "pr1", timestamp: "2026-11-25T08:00:00Z", cwd: "/work/demo-before-rename", message: { content: "Rename the project." } })}\n`,
	);
	const adapter = createAdapter({ projectsDir, ...withWorktrees });
	const { events } = await adapter.read({ repo, cursor: null });
	assert.ok(
		ofKind(events, "session").some((s) => s.ref.nativeId === "session-renamed"),
	);
});

test("finds the history of a repo whose path has characters Claude Code replaces", async () => {
	const { adapter, projectsDir } = setup();
	// Claude Code turns every character but a-z, A-Z and 0-9 into "-".
	fs.renameSync(
		path.join(projectsDir, "-work-demo"),
		path.join(projectsDir, "-work-my-repo-caf-"),
	);
	const { events } = await adapter.read({
		repo: RepoRoot.parse("/work/my_repo café"),
		cursor: null,
	});
	assert.ok(ofKind(events, "session").length > 0);
});

test("reads a transcript with more events than a call can take as arguments", async () => {
	const { projectsDir, adapter } = setup();
	const count = 300_000;
	const line = (i: number) =>
		JSON.stringify({
			type: "user",
			uuid: `big-${i}`,
			timestamp: "2026-11-22T08:00:00.000Z",
			message: { role: "user", content: `Prompt ${i}` },
			sessionId: "session-big",
			cwd: "/work/demo",
		});
	fs.writeFileSync(
		path.join(projectsDir, "-work-demo", "session-big.jsonl"),
		`${Array.from({ length: count }, (_, i) => line(i)).join("\n")}\n`,
	);
	const { events } = await adapter.read({ repo, cursor: null });
	const prompts = ofKind(events, "prompt").filter(
		(p) => p.session.nativeId === "session-big",
	);
	assert.equal(prompts.length, count);
});

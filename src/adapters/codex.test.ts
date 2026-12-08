import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { repo } from "../../test/examples.ts";
import {
	type EventKind,
	type EventOfKind,
	RepoRoot,
	SourceEvent,
} from "../domain/events.ts";
import { createAdapter } from "./codex.ts";

const demo = RepoRoot.parse(repo);
const fixtures = fileURLToPath(
	new URL("../../test/fixtures/codex", import.meta.url),
);
const CURRENT = "0190c0de-0000-7000-8000-000000000001";
const OLD = "0190c0de-0000-7000-8000-000000000002";
const SUB = "0190c0de-0000-7000-8000-000000000003";
const ZIPPED = "0190c0de-0000-7000-8000-000000000005";

function copyFixtures(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "staithe-codex-"));
	fs.cpSync(fixtures, dir, { recursive: true });
	return dir;
}

const readAll = (codexHome = fixtures) =>
	createAdapter({ codexHome }).read({ repo: demo, cursor: null });

const ofKind = <K extends EventKind>(
	events: SourceEvent[],
	kind: K,
): EventOfKind<K>[] =>
	events.filter((e): e is EventOfKind<K> => e.kind === kind);

test("reads live and archived sessions whose cwd is the repo or inside it", async () => {
	const { events } = await readAll();
	assert.deepEqual(
		ofKind(events, "session").map(({ ref, at, title, branch }) => ({
			id: ref.nativeId,
			at,
			title,
			branch,
		})),
		[
			{
				id: CURRENT,
				at: "2026-11-30T10:00:00.000Z",
				title: "Block LAN traffic",
				branch: "firewall",
			},
			{ id: SUB, at: "2026-12-01T08:00:00.000Z", title: null, branch: null },
			{
				id: ZIPPED,
				at: "2025-07-01T09:00:00.000Z",
				title: null,
				branch: "docs",
			},
			{ id: OLD, at: "2025-08-14T09:00:00.000Z", title: null, branch: "main" },
		],
	);
});

test("emits each real user prompt once and skips injected context", async () => {
	const { events } = await readAll();
	assert.deepEqual(
		ofKind(events, "prompt").map((p) => [
			p.session.nativeId,
			p.ref.nativeId,
			p.text,
		]),
		[
			[CURRENT, "msg_c1", "Block traffic to the LAN from the agent container."],
			[CURRENT, "msg_c2", "Also drop the old iptables role."],
			[SUB, "msg_s1", "Add a health check route."],
			[ZIPPED, "msg_z1", "Document the release script."],
			[OLD, `${OLD}:4`, "Rename the deploy script."],
		],
	);
});

test("emits one edit per path of each completed file change", async () => {
	const { events } = await readAll();
	assert.deepEqual(
		ofKind(events, "edit").map((e) => [
			e.ref.nativeId,
			e.target,
			e.prompt?.nativeId ?? null,
			e.at,
		]),
		[
			[
				"exec-c1:/work/demo/ansible/roles/nftables/tasks/main.yml",
				{ kind: "repo", path: "ansible/roles/nftables/tasks/main.yml" },
				"msg_c1",
				"2026-11-30T10:02:01.100Z",
			],
			[
				"exec-c1:/work/demo/ansible/roles/nftables/files/lan.nft",
				{ kind: "repo", path: "ansible/roles/nftables/files/lan.nft" },
				"msg_c1",
				"2026-11-30T10:02:01.100Z",
			],
			[
				"exec-c1:/tmp/scratch/notes.md",
				{ kind: "outside", absPath: "/tmp/scratch/notes.md", role: "scratch" },
				"msg_c1",
				"2026-11-30T10:02:01.100Z",
			],
			[
				"exec-c2:/work/demo/ansible/roles/iptables/tasks/main.yml",
				{ kind: "repo", path: "ansible/roles/iptables/tasks/main.yml" },
				"msg_c2",
				"2026-11-30T10:05:01.000Z",
			],
			[
				"exec-c3:/work/demo/ansible/site.yml",
				{ kind: "repo", path: "ansible/site.yml" },
				"msg_c2",
				"2026-11-30T10:06:01.000Z",
			],
			// The exec code computed this file's name, which only the file change records.
			[
				"exec-c3:/work/demo/ansible/inventory/hosts.yml",
				{ kind: "repo", path: "ansible/inventory/hosts.yml" },
				"msg_c2",
				"2026-11-30T10:06:01.000Z",
			],
			[
				"exec-s1:/work/demo/packages/api/src/health.ts",
				{ kind: "repo", path: "packages/api/src/health.ts" },
				"msg_s1",
				"2026-12-01T08:02:01.000Z",
			],
			[
				"exec-z1:/work/demo/README.md",
				{ kind: "repo", path: "README.md" },
				"msg_z1",
				"2025-07-01T09:01:10.000Z",
			],
			[
				"exec-o1:/work/demo/scripts/release.sh",
				{ kind: "repo", path: "scripts/release.sh" },
				`${OLD}:4`,
				"2025-08-14T09:01:11.000Z",
			],
		],
	);
});

test("an edit's diff shows the lines an add, update, delete, or move changed", async () => {
	const { events } = await readAll();
	const diffOf = (nativeId: string) =>
		ofKind(events, "edit").find((e) => e.ref.nativeId === nativeId)?.diff;
	assert.equal(
		diffOf("exec-c1:/work/demo/ansible/roles/nftables/files/lan.nft"),
		[
			"@@",
			"+table inet lan {",
			`+  chain output { ip daddr \${LAN} drop }`,
			"+}",
		].join("\n"),
	);
	assert.equal(
		diffOf("exec-c1:/work/demo/ansible/roles/nftables/tasks/main.yml"),
		"@@ -1,1 +1,2 @@\n - name: load rules\n+  notify: reload nftables\n",
	);
	assert.equal(
		diffOf("exec-c2:/work/demo/ansible/roles/iptables/tasks/main.yml"),
		["@@", "-- name: flush rules", "-  command: iptables -F"].join("\n"),
	);
	assert.equal(
		diffOf("exec-o1:/work/demo/scripts/release.sh"),
		[
			"--- /work/demo/scripts/deploy.sh",
			"+++ /work/demo/scripts/release.sh",
			"@@ -1 +1 @@",
			"-echo deploy",
			"+echo release",
			"",
		].join("\n"),
	);
});

test("a file change that failed or is still running emits no edit", async () => {
	const { events } = await readAll();
	const ids = ofKind(events, "edit").map((e) => e.ref.nativeId);
	assert.ok(!ids.some((id) => id.startsWith("exec-c4:")));
	assert.ok(!ids.some((id) => id.startsWith("exec-c5:")));
});

test("every event matches the schema and malformed lines are counted", async () => {
	const { events, skipped } = await readAll();
	for (const event of events) assert.deepEqual(SourceEvent.parse(event), event);
	// The truncated line in the current session.
	assert.equal(skipped, 1);
});

test("reads prompts and edits from a zstd-compressed session", async () => {
	const { events } = await readAll();
	const zipped = [
		...ofKind(events, "prompt"),
		...ofKind(events, "edit"),
	].filter((e) => e.session.nativeId === ZIPPED);
	assert.deepEqual(
		zipped.map((e) => [e.kind, e.ref.nativeId]),
		[
			["prompt", "msg_z1"],
			["edit", "exec-z1:/work/demo/README.md"],
		],
	);
});

test("a compressed session that fails to decompress counts as one skipped record", async () => {
	const dir = copyFixtures();
	fs.writeFileSync(
		path.join(
			dir,
			`archived_sessions/rollout-2025-06-01T09-00-00-${ZIPPED.replace(/5$/, "6")}.jsonl.zst`,
		),
		"not a zstd frame\n",
	);
	const { skipped } = await readAll(dir);
	assert.equal(skipped, 2);
});

test("a compressed session that cannot be opened fails the read instead of the process", async () => {
	const dir = copyFixtures();
	const file = path.join(
		dir,
		`archived_sessions/rollout-2025-06-01T09-00-00-${ZIPPED.replace(/5$/, "6")}.jsonl.zst`,
	);
	fs.writeFileSync(file, "");
	fs.chmodSync(file, 0o000);
	await assert.rejects(readAll(dir), { code: "EACCES" });
});

test("a second read with the cursor skips unchanged files", async () => {
	const dir = copyFixtures();
	const adapter = createAdapter({ codexHome: dir });
	const first = await adapter.read({ repo: demo, cursor: null });
	const second = await adapter.read({ repo: demo, cursor: first.cursor });
	assert.deepEqual(second.events, []);

	const sub = path.join(
		dir,
		`sessions/2026/12/01/rollout-2026-12-01T08-00-00-${SUB}.jsonl`,
	);
	fs.appendFileSync(
		sub,
		`${JSON.stringify({
			timestamp: "2026-12-01T08:05:00.000Z",
			type: "response_item",
			payload: {
				type: "message",
				id: "msg_s2",
				role: "user",
				content: [{ type: "input_text", text: "Now add a test." }],
			},
		})}\n`,
	);
	const third = await adapter.read({ repo: demo, cursor: second.cursor });
	assert.deepEqual(
		third.events.map((e) => [e.kind, "ref" in e ? e.ref.nativeId : null]),
		[
			["session", SUB],
			["prompt", "msg_s1"],
			["edit", "exec-s1:/work/demo/packages/api/src/health.ts"],
			["prompt", "msg_s2"],
		],
	);
});

test("a cursor written before worktree sessions counted rereads every session", async () => {
	const dir = copyFixtures();
	const adapter = createAdapter({ codexHome: dir });
	const first = await adapter.read({ repo: demo, cursor: null });
	const { files } = JSON.parse(first.cursor ?? "{}");
	const second = await adapter.read({
		repo: demo,
		cursor: JSON.stringify(files),
	});
	assert.deepEqual(second.events, first.events);
});

test("a renamed thread rereads every session to update its title", async () => {
	const dir = copyFixtures();
	const adapter = createAdapter({ codexHome: dir });
	const first = await adapter.read({ repo: demo, cursor: null });
	fs.appendFileSync(
		path.join(dir, "session_index.jsonl"),
		`${JSON.stringify({ id: SUB, thread_name: "Health check", updated_at: "2026-12-01T09:00:00Z" })}\n`,
	);
	const second = await adapter.read({ repo: demo, cursor: first.cursor });
	assert.deepEqual(
		ofKind(second.events, "session").map((s) => [s.ref.nativeId, s.title]),
		[
			[CURRENT, "Block LAN traffic"],
			[SUB, "Health check"],
			[ZIPPED, null],
			[OLD, null],
		],
	);
});

// A home and a git that list one live worktree, `/work/demo-feature`.
const withWorktrees = {
	home: "/home/dev",
	git: async () => "worktree /work/demo\n\nworktree /work/demo-feature\n",
};

test("reads sessions from live and removed worktrees and files their edits under the repo", async () => {
	const { events } = await createAdapter({
		codexHome: fixtures,
		...withWorktrees,
	}).read({ repo: demo, cursor: null });
	const sessions = ofKind(events, "session").map((s) => s.ref.nativeId);
	assert.ok(sessions.includes("0190c0de-0000-7000-8000-000000000006"));
	assert.ok(sessions.includes("0190c0de-0000-7000-8000-000000000007"));
	// A t3code worktree of `demo-web` is another repo.
	assert.ok(!sessions.includes("0190c0de-0000-7000-8000-000000000008"));
	assert.deepEqual(
		ofKind(events, "edit")
			.filter((e) => /^exec-[wg]1:/.test(e.ref.nativeId))
			.map((e) => e.target),
		[
			{ kind: "repo", path: "packages/api/src/version.ts" },
			{ kind: "outside", absPath: "/home/dev/notes/routes.txt", role: "other" },
			{ kind: "repo", path: "ansible/requirements.yml" },
		],
	);
});

test("a missing Codex folder reads as empty", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "staithe-codex-"));
	const result = await readAll(path.join(dir, ".codex"));
	assert.deepEqual(result.events, []);
	assert.equal(result.skipped, 0);
});

const line = (timestamp: string, type: string, payload: object) =>
	`${JSON.stringify({ timestamp, type, payload })}\n`;
const userMessage = (timestamp: string, id: string, text: string) =>
	line(timestamp, "response_item", {
		type: "message",
		id,
		role: "user",
		content: [{ type: "input_text", text }],
	});

test("a forked session skips the prompts it copied from its parent", async () => {
	const dir = copyFixtures();
	const fork = "0190c0de-0001-7000-8000-000000000007";
	fs.writeFileSync(
		path.join(
			dir,
			`sessions/2026/12/01/rollout-2026-12-01T10-00-00-${fork}.jsonl`,
		),
		line("2026-12-01T10:00:00.000Z", "session_meta", {
			id: fork,
			forked_from_id: CURRENT,
			timestamp: "2026-12-01T10:00:00.000Z",
			cwd: "/work/demo",
		}) +
			userMessage(
				"2026-12-01T10:00:00.001Z",
				"msg_0190c0de-0000-7000-8000-0000000000a1",
				"Block traffic to the LAN from the agent container.",
			) +
			userMessage(
				"2026-12-01T10:00:05.000Z",
				"msg_0190c0de-0001-7000-8000-0000000000a2",
				"Write the firewall test.",
			),
	);
	const { events } = await readAll(dir);
	assert.deepEqual(
		ofKind(events, "prompt")
			.filter((p) => p.session.nativeId === fork)
			.map((p) => p.text),
		["Write the firewall test."],
	);
});

test("a session continued in a second file keeps one session event and its start time", async () => {
	const dir = copyFixtures();
	fs.writeFileSync(
		path.join(
			dir,
			`sessions/2026/12/01/rollout-2026-12-01T09-30-00-${SUB}_0190c0de-0002-7000-8000-000000000008.jsonl`,
		),
		line("2026-12-01T09:30:00.000Z", "session_meta", {
			id: SUB,
			timestamp: "2026-12-01T09:30:00.000Z",
			cwd: "/work/demo",
			history_base: { thread_id: SUB, end_ordinal_exclusive: 12 },
		}) +
			userMessage(
				"2026-12-01T09:31:00.000Z",
				"msg_s3",
				"Wire the route into the server.",
			),
	);
	const { events } = await readAll(dir);
	assert.deepEqual(
		ofKind(events, "session")
			.filter((s) => s.ref.nativeId === SUB)
			.map((s) => s.at),
		["2026-12-01T08:00:00.000Z"],
	);
	assert.deepEqual(
		ofKind(events, "prompt")
			.filter((p) => p.session.nativeId === SUB)
			.map((p) => p.ref.nativeId),
		["msg_s1", "msg_s3"],
	);
});

// Writes a session in the repo whose user messages are `texts`, and returns
// its prompts.
async function promptsOf(texts: string[]): Promise<string[]> {
	const dir = copyFixtures();
	const id = "0190c0de-0000-7000-8000-000000000009";
	const record = (type: string, payload: object) =>
		JSON.stringify({ timestamp: "2026-12-05T09:00:00.000Z", type, payload });
	const lines = [
		record("session_meta", {
			id,
			timestamp: "2026-12-05T09:00:00.000Z",
			cwd: repo,
		}),
		...texts.map((text) =>
			record("response_item", {
				type: "message",
				role: "user",
				content: [{ type: "input_text", text }],
			}),
		),
	];
	const folder = path.join(dir, "sessions", "2026", "12", "05");
	fs.mkdirSync(folder, { recursive: true });
	fs.writeFileSync(
		path.join(folder, `rollout-2026-12-05T09-00-00-${id}.jsonl`),
		`${lines.join("\n")}\n`,
	);
	const { events } = await readAll(dir);
	return ofKind(events, "prompt")
		.filter((p) => p.session.nativeId === id)
		.map((p) => p.text);
}

test("reads a session with more events than a call can take as arguments", async () => {
	const count = 300_000;
	const prompts = await promptsOf(
		Array.from({ length: count }, (_, i) => `Prompt ${i}`),
	);
	assert.equal(prompts.length, count);
});

test("keeps a prompt that is a single tag pair Codex does not inject", async () => {
	assert.deepEqual(
		await promptsOf([
			"<environment_context>\n  <cwd>/work/demo</cwd>\n</environment_context>",
			"<user_instructions>Keep changes small.</user_instructions>",
			"<turn_aborted>\nThe user interrupted the turn.\n</turn_aborted>",
			"<skill>\n<name>demo</name>\nUse this skill to demo.\n</skill>",
			'<external_codex_apps_open_page>{"page_id":null}</external_codex_apps_open_page>',
			"<some_future_block>added by a later Codex</some_future_block>",
			"<button>Save</button>",
		]),
		["<button>Save</button>"],
	);
});

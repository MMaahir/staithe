import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChangeSetDetail, EditView } from "../../src/query/change-sets.ts";
import { diffStat, parseDiff, sessionChanges } from "./group.ts";

type SessionDetail = ChangeSetDetail["sessions"][number];

const order = ["cli", "firewall", "tests"];

function repoEdit(
	id: string,
	at: string,
	path: string,
	component: string | null,
	diff: string | null = null,
): EditView {
	return {
		id,
		at,
		target: { kind: "repo", path, component },
		diff,
	} as EditView;
}

function outsideEdit(
	id: string,
	at: string,
	absPath: string,
	role: "plan" | "memory" | "scratch" | "other",
): EditView {
	return {
		id,
		at,
		target: { kind: "outside", absPath, role },
		diff: null,
	} as EditView;
}

function session(
	prompts: { id: string; at: string; text: string; edits: EditView[] }[],
	otherEdits: EditView[] = [],
): SessionDetail {
	return {
		id: "t3:thread-1",
		members: ["t3:thread-1", "claude:abc", "claude:def"],
		title: "Fix the firewall",
		branch: "fix-firewall",
		span: {
			start: "2026-01-01T10:00:00.000Z",
			end: "2026-01-01T12:00:00.000Z",
		},
		prompts,
		otherEdits,
	} as SessionDetail;
}

test("a prompt with no edits still shows, in order, with nothing under it", () => {
	const view = sessionChanges(
		session([
			{
				id: "t3:p1",
				at: "2026-01-01T10:00:00.000Z",
				text: "Look at the firewall",
				edits: [],
			},
			{
				id: "t3:p2",
				at: "2026-01-01T11:00:00.000Z",
				text: "Now fix it",
				edits: [
					repoEdit(
						"e1",
						"2026-01-01T11:01:00.000Z",
						"nft/rules.conf",
						"firewall",
					),
				],
			},
		]),
		order,
	);
	assert.deepEqual(
		view.prompts.map((p) => [p.text, p.fileCount]),
		[
			["Look at the firewall", 0],
			["Now fix it", 1],
		],
	);
	assert.deepEqual(view.prompts[0]?.components, []);
});

test("a prompt's files group by component in map order, unmapped last", () => {
	const view = sessionChanges(
		session([
			{
				id: "t3:p1",
				at: "2026-01-01T10:00:00.000Z",
				text: "Do it all",
				edits: [
					repoEdit("e1", "2026-01-01T10:01:00.000Z", "README.md", null),
					repoEdit("e2", "2026-01-01T10:02:00.000Z", "tests/b.py", "tests"),
					repoEdit("e3", "2026-01-01T10:03:00.000Z", "src/cli.ts", "cli"),
					repoEdit("e4", "2026-01-01T10:04:00.000Z", "tests/a.py", "tests"),
				],
			},
		]),
		order,
	);
	assert.deepEqual(
		view.prompts[0]?.components.map((g) => [
			g.component,
			g.files.map((f) => f.path),
		]),
		[
			["cli", ["src/cli.ts"]],
			["tests", ["tests/a.py", "tests/b.py"]],
			[null, ["README.md"]],
		],
	);
});

test("edits to one file under a prompt become one file with every edit in time order and summed counts", () => {
	const view = sessionChanges(
		session([
			{
				id: "t3:p1",
				at: "2026-01-01T10:00:00.000Z",
				text: "Tighten the rules",
				edits: [
					repoEdit(
						"late",
						"2026-01-01T10:05:00.000Z",
						"nft/rules.conf",
						"firewall",
						"@@ -1,1 +1,2 @@\n-a\n+b\n+c\n",
					),
					repoEdit(
						"early",
						"2026-01-01T10:01:00.000Z",
						"nft/rules.conf",
						"firewall",
						"@@ -4,2 +4,1 @@\n-x\n-y\n+z\n",
					),
				],
			},
		]),
		order,
	);
	const [file] = view.prompts[0]?.components[0]?.files ?? [];
	assert.deepEqual(
		file?.edits.map((e) => e.id),
		["early", "late"],
	);
	assert.deepEqual([file?.added, file?.removed], [3, 3]);
});

test("outside-repo edits leave the prompts and gather per session by role", () => {
	const view = sessionChanges(
		session(
			[
				{
					id: "t3:p1",
					at: "2026-01-01T10:00:00.000Z",
					text: "Plan first",
					edits: [
						outsideEdit(
							"o1",
							"2026-01-01T10:01:00.000Z",
							"/h/.claude/plans/x.md",
							"plan",
						),
						outsideEdit(
							"o2",
							"2026-01-01T10:02:00.000Z",
							"/tmp/s/notes.txt",
							"scratch",
						),
					],
				},
			],
			[
				outsideEdit(
					"o3",
					"2026-01-01T10:03:00.000Z",
					"/h/.claude/memory/m.md",
					"memory",
				),
				repoEdit("e1", "2026-01-01T10:04:00.000Z", "src/cli.ts", "cli"),
			],
		),
		order,
	);
	assert.deepEqual(view.prompts[0]?.components, []);
	assert.deepEqual(
		view.outside.map((g) => [g.role, g.files.map((f) => f.path)]),
		[
			["plan", ["/h/.claude/plans/x.md"]],
			["memory", ["/h/.claude/memory/m.md"]],
			["scratch", ["/tmp/s/notes.txt"]],
		],
	);
	assert.deepEqual(
		view.unprompted.map((g) => g.component),
		["cli"],
	);
});

test("a session's harnesses are its members' sources, each once", () => {
	assert.deepEqual(sessionChanges(session([]), order).harnesses, [
		"t3",
		"claude",
	]);
});

test("a unified diff drops its file headers and numbers lines from each hunk", () => {
	const lines = parseDiff(
		"--- a/x\n+++ b/x\n@@ -10,3 +10,3 @@ fn\n keep\n-old\n+new\n\\ No newline at end of file\n",
	);
	assert.deepEqual(
		lines?.map((l) => [l.kind, l.text, l.old, l.new]),
		[
			["hunk", "@@ -10,3 +10,3 @@ fn", null, null],
			["context", "keep", 10, 10],
			["del", "old", 11, null],
			["add", "new", null, 11],
			["note", "\\ No newline at end of file", null, null],
		],
	);
});

test("a removed line that starts with dashes inside a hunk stays a removal", () => {
	assert.deepEqual(diffStat("@@ -1,1 +0,0 @@\n----\n"), {
		added: 0,
		removed: 1,
	});
});

test("an edit tool's JSON input reads as the text it replaced and its replacement", () => {
	const replaced = parseDiff(
		JSON.stringify({ filePath: "/r/a.ts", oldString: "a\nb", newString: "c" }),
	);
	assert.deepEqual(
		replaced?.map((l) => [l.kind, l.text]),
		[
			["del", "a"],
			["del", "b"],
			["add", "c"],
		],
	);
	const created = parseDiff(
		JSON.stringify({ type: "create", filePath: "/r/n.ts", content: "x\ny" }),
	);
	assert.deepEqual(
		created?.map((l) => l.kind),
		["add", "add"],
	);
});

test("a tool's reply in place of a diff counts as no diff", () => {
	assert.equal(
		parseDiff("The file /r/a.ts has been updated successfully."),
		null,
	);
	assert.equal(parseDiff("File created successfully at: /r/b.ts"), null);
	assert.equal(
		parseDiff('{"filePath":"/r/a.ts","oldStr… output truncated'),
		null,
	);
	assert.equal(parseDiff(null), null);
});

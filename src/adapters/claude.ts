import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
	Iso,
	type NativeRef,
	type RepoRoot,
	type SourceEvent,
} from "../domain/events.ts";
import type { Adapter } from "./adapter.ts";
import { createTargetResolver } from "./targets.ts";
import {
	readWorkspaces,
	type WorkspaceOptions,
	type Workspaces,
} from "./worktrees.ts";

const Block = z.object({
	type: z.string(),
	text: z.string().optional(),
	id: z.string().optional(),
	name: z.string().optional(),
	input: z.unknown().optional(),
});
const Message = z.object({
	content: z.union([z.string(), z.array(Block)]),
});

const Line = z.object({
	type: z.string(),
	timestamp: Iso.optional(),
	gitBranch: z.string().optional(),
	cwd: z.string().optional(),
});
const Known = z.discriminatedUnion("type", [
	Line.extend({
		type: z.literal("user"),
		uuid: z.string().min(1),
		timestamp: Iso,
		isMeta: z.boolean().optional(),
		message: Message,
	}),
	Line.extend({
		type: z.literal("assistant"),
		timestamp: Iso,
		message: Message,
	}),
	Line.extend({ type: z.literal("custom-title"), customTitle: z.string() }),
]);
type Known = z.infer<typeof Known>;
const knownTypes = new Set<string>(
	Known.options.map((o) => o.shape.type.value),
);

const Hunk = z.object({ old_string: z.string(), new_string: z.string() });

// Each edit tool's input, parsed into the file it touched and a diff.
const editTools = new Map<
	string,
	z.ZodType<{ file: string; diff: string | null }>
>([
	[
		"Edit",
		Hunk.extend({ file_path: z.string() }).transform((i) => ({
			file: i.file_path,
			diff: hunk(i.old_string, i.new_string),
		})),
	],
	[
		"MultiEdit",
		z
			.object({ file_path: z.string(), edits: z.array(Hunk) })
			.transform((i) => ({
				file: i.file_path,
				diff: i.edits.map((e) => hunk(e.old_string, e.new_string)).join("\n"),
			})),
	],
	[
		"Write",
		z
			.object({ file_path: z.string(), content: z.string() })
			.transform((i) => ({ file: i.file_path, diff: hunk("", i.content) })),
	],
	[
		"NotebookEdit",
		z
			.object({ notebook_path: z.string() })
			.transform((i) => ({ file: i.notebook_path, diff: null })),
	],
]);

const Stamp = z.object({ size: z.number(), mtimeMs: z.number() });
const Cursor = z.record(z.string(), Stamp);
type Cursor = z.infer<typeof Cursor>;

function lines(text: string): string[] {
	return text === "" ? [] : text.replace(/\n$/, "").split("\n");
}

function hunk(before: string, after: string): string {
	return [
		"@@",
		...lines(before).map((l) => `-${l}`),
		...lines(after).map((l) => `+${l}`),
	].join("\n");
}

function parseCursor(value: string | null): Cursor {
	if (value === null) return {};
	try {
		return Cursor.parse(JSON.parse(value));
	} catch {
		return {};
	}
}

function parseLine(
	text: string,
): { line: z.infer<typeof Line>; known: Known | null } | null {
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return null;
	}
	const line = Line.safeParse(json);
	if (!line.success) return null;
	if (!knownTypes.has(line.data.type)) return { line: line.data, known: null };
	const known = Known.safeParse(json);
	return known.success ? { line: line.data, known: known.data } : null;
}

// The text a person typed, or null when the record is not real user input.
function promptText(record: Extract<Known, { type: "user" }>): string | null {
	if (record.isMeta) return null;
	const { content } = record.message;
	if (
		typeof content !== "string" &&
		content.some((b) => b.type === "tool_result")
	)
		return null;
	const raw =
		typeof content === "string"
			? content
			: content
					.flatMap((b) =>
						b.type === "text" && b.text !== undefined ? [b.text] : [],
					)
					.join("\n");
	const text = raw
		.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
		.trim();
	if (
		text === "" ||
		text.startsWith("<local-command-") ||
		text.startsWith("Caveat:")
	)
		return null;
	const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1];
	if (command === undefined) return text;
	const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? "";
	return `${command.trim()} ${args.trim()}`.trim();
}

// Claude Code names a project folder after the folder it ran in, with every
// character but a-z, A-Z and 0-9 turned into "-".
export const slugOf = (dir: string): string =>
	dir.replace(/[^a-zA-Z0-9]/g, "-");

// `file` is relative to the projects folder. `byPrefix` marks a folder matched
// only by the t3code worktree prefix, not by a live workspace's name.
type Transcript = {
	file: string;
	session: string;
	isSubagent: boolean;
	byPrefix: boolean;
};

export function createAdapter({
	home = os.homedir(),
	git,
	projectsDir = path.join(home, ".claude", "projects"),
}: WorkspaceOptions & {
	projectsDir?: string;
} = {}): Adapter {
	const targetOf = createTargetResolver(projectsDir);

	// Reads one transcript. A subagent transcript adds only its edits, under the
	// parent session and with no prompt.
	function readTranscript(
		repo: RepoRoot,
		workspaces: Workspaces,
		{ file, session: nativeId, isSubagent, byPrefix }: Transcript,
	): { events: SourceEvent[]; skipped: number } {
		const session: NativeRef = { source: "claude", nativeId };
		const events: SourceEvent[] = [];
		let skipped = 0;
		let cwd: string | null = null;
		let at: Iso | null = null;
		let branch: string | null = null;
		let title: string | null = null;
		let prompt: NativeRef | null = null;

		const text = fs.readFileSync(path.join(projectsDir, file), "utf8");
		for (const raw of text.split("\n")) {
			if (raw.trim() === "") continue;
			const parsed = parseLine(raw);
			if (parsed === null) {
				skipped++;
				continue;
			}
			const { line, known } = parsed;
			cwd ??= line.cwd ?? null;
			at ??= line.timestamp ?? null;
			if (branch === null && line.gitBranch) branch = line.gitBranch;
			if (known === null) continue;

			if (known.type === "custom-title") {
				if (known.customTitle !== "") title = known.customTitle;
			} else if (known.type === "user") {
				const text = isSubagent ? null : promptText(known);
				if (text === null) continue;
				prompt = { source: "claude", nativeId: known.uuid };
				events.push({
					kind: "prompt",
					repo,
					at: known.timestamp,
					ref: prompt,
					session,
					text,
				});
			} else if (typeof known.message.content !== "string") {
				for (const block of known.message.content) {
					const tool =
						block.type === "tool_use" && block.name !== undefined
							? editTools.get(block.name)
							: undefined;
					if (tool === undefined) continue;
					const input = tool.safeParse(block.input);
					const target = input.success
						? targetOf(workspaces, input.data.file)
						: null;
					if (!input.success || target === null || !block.id) {
						skipped++;
						continue;
					}
					events.push({
						kind: "edit",
						repo,
						at: known.timestamp,
						ref: { source: "claude", nativeId: block.id },
						session,
						prompt: isSubagent ? null : prompt,
						target,
						diff: input.data.diff,
					});
				}
			}
		}
		// A folder found by the t3code prefix may belong to a repo whose name
		// starts with this one's, such as `demo-web` for `demo`.
		if (byPrefix && cwd !== null && workspaces.relativePath(cwd) === null)
			return { events: [], skipped: 0 };
		if (!isSubagent && at !== null)
			events.unshift({
				kind: "session",
				repo,
				at,
				ref: session,
				title,
				branch,
			});
		return { events, skipped };
	}

	return {
		source: "claude",
		async read({ repo, cursor }) {
			const workspaces = await readWorkspaces(repo, { home, git });
			const slugs = new Set(workspaces.roots.map(slugOf));
			// A removed t3code worktree leaves its project folder behind.
			const t3Prefix = `${slugOf(workspaces.t3Worktrees)}-`;
			const folders = fs.existsSync(projectsDir)
				? fs
						.readdirSync(projectsDir)
						.filter((name) => slugs.has(name) || name.startsWith(t3Prefix))
						.sort()
				: [];
			const transcripts = folders.flatMap((folder): Transcript[] => {
				const byPrefix = !slugs.has(folder);
				const entries = fs.readdirSync(path.join(projectsDir, folder), {
					withFileTypes: true,
				});
				entries.sort((a, b) => a.name.localeCompare(b.name));
				const sessions = entries
					.filter((e) => e.isFile() && e.name.endsWith(".jsonl"))
					.map((e) => ({
						file: path.join(folder, e.name),
						session: e.name.slice(0, -".jsonl".length),
						isSubagent: false,
						byPrefix,
					}));
				const subagents = entries
					.filter((e) => e.isDirectory())
					.flatMap((e) => {
						const sub = path.join(folder, e.name, "subagents");
						if (!fs.existsSync(path.join(projectsDir, sub))) return [];
						return fs
							.readdirSync(path.join(projectsDir, sub))
							.filter((name) => name.endsWith(".jsonl"))
							.sort()
							.map((name) => ({
								file: path.join(sub, name),
								session: e.name,
								isSubagent: true,
								byPrefix,
							}));
					});
				return [...sessions, ...subagents];
			});

			const seen = parseCursor(cursor);
			const next: Cursor = {};
			const events: SourceEvent[] = [];
			let skipped = 0;
			for (const transcript of transcripts) {
				const { file } = transcript;
				// Stat before reading, so a write that lands mid-read is picked up next time.
				const { size, mtimeMs } = fs.statSync(path.join(projectsDir, file));
				next[file] = { size, mtimeMs };
				const prev = seen[file];
				if (prev?.size === size && prev.mtimeMs === mtimeMs) continue;
				const result = readTranscript(repo, workspaces, transcript);
				for (const event of result.events) events.push(event);
				skipped += result.skipped;
			}
			return { events, cursor: JSON.stringify(next), skipped };
		},
	};
}

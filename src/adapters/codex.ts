import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { z } from "zod";
import {
	type EditTarget,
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

const Stamp = z.object({ size: z.number(), mtimeMs: z.number() });
type Stamp = z.infer<typeof Stamp>;
const Stamps = z.record(z.string(), Stamp);
type Stamps = z.infer<typeof Stamps>;
// The stamps sit under `files` so that a cursor from before worktree sessions
// counted fails to parse, and the sessions it skipped are read again.
const Cursor = z.object({ files: Stamps });

const Envelope = z.object({
	type: z.string(),
	payload: z
		.object({
			type: z.string().optional(),
			role: z.string().optional(),
			item: z.object({ type: z.string() }).optional(),
		})
		.optional(),
});

const AbsPath = z.string().refine(path.isAbsolute);

// Codex records an added or deleted file whole, and an update as a diff.
const Change = z.discriminatedUnion("type", [
	z.object({ type: z.literal("add"), content: z.string() }),
	z.object({ type: z.literal("delete"), content: z.string() }),
	z.object({
		type: z.literal("update"),
		unified_diff: z.string(),
		move_path: AbsPath.nullish(),
	}),
]);
type Change = z.infer<typeof Change>;
type FileEdit = { absPath: string; diff: string };

function fileEdit(absPath: string, change: Change): FileEdit {
	switch (change.type) {
		case "add":
			return { absPath, diff: wholeFile("+", change.content) };
		case "delete":
			return { absPath, diff: wholeFile("-", change.content) };
		case "update":
			// A moved file is edited at its new path, and the diff headers keep the old one.
			return change.move_path
				? {
						absPath: change.move_path,
						diff: `--- ${absPath}\n+++ ${change.move_path}\n${change.unified_diff}`,
					}
				: { absPath, diff: change.unified_diff };
	}
}

function wholeFile(sign: "+" | "-", content: string): string {
	const lines = content === "" ? [] : content.replace(/\n$/, "").split("\n");
	return ["@@", ...lines.map((l) => `${sign}${l}`)].join("\n");
}

type CodexRecord =
	| {
			kind: "meta";
			id: string;
			at: Iso;
			cwd: string;
			branch: string | null;
			forkedFrom: string | null;
			continued: boolean;
	  }
	| { kind: "user"; id: string | null; at: Iso; texts: string[] }
	| { kind: "change"; id: string; at: Iso; files: FileEdit[] };

const recordSchemas: Record<string, z.ZodType<CodexRecord>> = {
	session_meta: z
		.object({
			payload: z.object({
				id: z.string().min(1),
				timestamp: Iso,
				cwd: z.string().refine(path.isAbsolute),
				git: z.object({ branch: z.string().optional() }).nullish(),
				forked_from_id: z.string().min(1).optional(),
				history_base: z.unknown().optional(),
			}),
		})
		.transform(({ payload: p }) => ({
			kind: "meta",
			id: p.id,
			at: p.timestamp,
			cwd: path.resolve(p.cwd),
			branch: p.git?.branch ?? null,
			forkedFrom: p.forked_from_id ?? null,
			continued: p.history_base !== undefined,
		})),
	"response_item/message/user": z
		.object({
			timestamp: Iso,
			payload: z.object({
				id: z.string().min(1).optional(),
				content: z.array(
					z.object({ type: z.string(), text: z.string().optional() }),
				),
			}),
		})
		.transform(({ timestamp, payload }) => ({
			kind: "user",
			id: payload.id ?? null,
			at: timestamp,
			texts: payload.content.flatMap((c) => c.text ?? []),
		})),
	"event_msg/item_completed/FileChange": z
		.object({
			timestamp: Iso,
			payload: z.object({
				item: z.object({
					id: z.string().min(1),
					status: z.string(),
					changes: z.record(AbsPath, Change),
				}),
			}),
		})
		.transform(({ timestamp, payload: { item } }) => ({
			kind: "change",
			id: item.id,
			at: timestamp,
			// A change that did not complete never reached the file.
			files:
				item.status === "completed"
					? Object.entries(item.changes).map(([p, c]) => fileEdit(p, c))
					: [],
		})),
};

const IndexEntry = z.object({ id: z.string(), thread_name: z.string() });

function parseJsonOr(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

function parseRecord(line: string): CodexRecord | "malformed" | null {
	const json = parseJsonOr(line);
	const envelope = Envelope.safeParse(json);
	if (!envelope.success) return "malformed";
	const { type, payload } = envelope.data;
	const key = [
		type,
		payload?.type,
		payload?.type === "message" ? payload.role : payload?.item?.type,
	]
		.filter(Boolean)
		.join("/");
	const schema = recordSchemas[key];
	if (schema === undefined) return null;
	const record = schema.safeParse(json);
	return record.success ? record.data : "malformed";
}

function readSession(
	text: string,
	repo: RepoRoot,
	workspaces: Workspaces,
	targetOf: (absPath: string) => EditTarget | null,
	titles: Map<string, string>,
): { events: SourceEvent[]; skipped: number } {
	const lines = text.split("\n");
	const meta = parseRecord(lines[0] ?? "");
	if (meta === null || meta === "malformed" || meta.kind !== "meta")
		return { events: [], skipped: 1 };
	if (workspaces.relativePath(meta.cwd) === null)
		return { events: [], skipped: 0 };

	const session: NativeRef = { source: "codex", nativeId: meta.id };
	// A long session continues in a second file with the same id. Only the
	// first file emits the session, so its start time stays the real one.
	const events: SourceEvent[] = meta.continued
		? []
		: [
				{
					kind: "session",
					repo,
					at: meta.at,
					ref: session,
					title: titles.get(meta.id) ?? null,
					branch: meta.branch,
				},
			];
	let prompt: NativeRef | null = null;
	let skipped = 0;
	for (const [i, line] of lines.entries()) {
		if (i === 0 || line.trim() === "") continue;
		const record = parseRecord(line);
		if (record === "malformed") skipped++;
		else if (record?.kind === "user") {
			const text = record.texts.filter((t) => !isInjected(t)).join("\n");
			if (text === "") continue;
			if (meta.forkedFrom !== null && copiedFromParent(record.id, meta.id))
				continue;
			prompt = {
				source: "codex",
				nativeId: record.id ?? `${meta.id}:${i + 1}`,
			};
			events.push({
				kind: "prompt",
				repo,
				at: record.at,
				ref: prompt,
				session,
				text,
			});
		} else if (record?.kind === "change") {
			for (const { absPath, diff } of record.files) {
				const target = targetOf(absPath);
				if (target === null) {
					skipped++;
					continue;
				}
				events.push({
					kind: "edit",
					repo,
					at: record.at,
					ref: { source: "codex", nativeId: `${record.id}:${absPath}` },
					session,
					prompt,
					target,
					diff,
				});
			}
		}
	}
	return { events, skipped };
}

// A fork's file starts with a copy of its parent's messages, under the
// parent's ids. Codex ids are UUIDv7s, which sort by creation time, so a
// copied message's id sorts before the fork's own id.
const UUID_V7 =
	/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function copiedFromParent(messageId: string | null, forkId: string): boolean {
	const uuid = messageId?.replace(/^msg_/, "");
	if (uuid === undefined || !UUID_V7.test(uuid) || !UUID_V7.test(forkId))
		return false;
	return uuid < forkId;
}

// Codex adds AGENTS.md, environment, instruction, skill and app blocks as
// user messages, each one whole message wrapped in one tag. Codex names
// these tags in snake_case (environment_context, turn_aborted,
// external_codex_apps_open_page), except <skill>. A user's own one-word tag,
// such as <button>Save</button>, stays a prompt.
const injectedTag = /^<([a-z]+(?:_[a-z]+)+|skill)>[\s\S]*<\/\1>$/;

function isInjected(text: string): boolean {
	const t = text.trim();
	return t.startsWith("# AGENTS.md") || injectedTag.test(t);
}

async function stampOf(file: string): Promise<Stamp | undefined> {
	try {
		const { size, mtimeMs } = await fs.stat(file);
		return { size, mtimeMs };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

async function listSessionFiles(dir: string): Promise<string[]> {
	try {
		const entries = await fs.readdir(dir, { recursive: true });
		return entries
			.filter((e) => e.endsWith(".jsonl") || e.endsWith(".jsonl.zst"))
			.map((e) => path.join(dir, e))
			.sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

const zstdDecompress = promisify(zlib.zstdDecompress);

// Codex compresses older session files with zstd. A file that fails to
// decompress reads as null and counts as one skipped record.
async function readSessionText(file: string): Promise<string | null> {
	const bytes = await fs.readFile(file);
	if (!file.endsWith(".zst")) return bytes.toString("utf8");
	try {
		return (await zstdDecompress(bytes)).toString("utf8");
	} catch {
		return null;
	}
}

// The first line is the session's metadata, including its working directory.
// Reading only that line lets a repo skip other repos' sessions without
// decompressing them. Null when the line can't be read.
async function readFirstLine(file: string): Promise<string | null> {
	const source = createReadStream(file);
	// pipeline, not pipe: pipe drops the file's open error, which then
	// throws as an unhandled stream error and stops the process.
	const stream = file.endsWith(".zst")
		? pipeline(source, zlib.createZstdDecompress(), () => {})
		: source;
	stream.setEncoding("utf8");
	let head = "";
	try {
		for await (const chunk of stream) {
			head += chunk;
			const end = head.indexOf("\n");
			if (end !== -1) return head.slice(0, end);
		}
		return head;
	} catch {
		return null;
	} finally {
		source.destroy();
		stream.destroy();
	}
}

async function readTitles(
	file: string,
): Promise<{ titles: Map<string, string>; skipped: number }> {
	const titles = new Map<string, string>();
	let skipped = 0;
	for (const line of (await fs.readFile(file, "utf8")).split("\n")) {
		if (line.trim() === "") continue;
		const entry = IndexEntry.safeParse(parseJsonOr(line));
		if (!entry.success) skipped++;
		else if (entry.data.thread_name !== "")
			titles.set(entry.data.id, entry.data.thread_name);
	}
	return { titles, skipped };
}

function parseCursor(cursor: string | null): Stamps {
	if (cursor === null) return {};
	const parsed = Cursor.safeParse(parseJsonOr(cursor));
	return parsed.success ? parsed.data.files : {};
}

const sameStamp = (a: Stamp | undefined, b: Stamp | undefined): boolean =>
	a?.size === b?.size && a?.mtimeMs === b?.mtimeMs;

export function createAdapter({
	home = os.homedir(),
	git,
	codexHome = path.join(home, ".codex"),
}: WorkspaceOptions & {
	codexHome?: string;
} = {}): Adapter {
	const resolveTarget = createTargetResolver(
		path.join(home, ".claude", "projects"),
	);
	// Codex moves a session file into archived_sessions when its thread is archived.
	const sessionDirs = ["sessions", "archived_sessions"].map((d) =>
		path.join(codexHome, d),
	);
	// Codex keeps thread names in this index, not in the session files.
	const indexFile = path.join(codexHome, "session_index.jsonl");
	return {
		source: "codex",
		async read({ repo, cursor }) {
			const workspaces = await readWorkspaces(repo, { home, git });
			const targetOf = (absPath: string) => resolveTarget(workspaces, absPath);
			const previous = parseCursor(cursor);
			const next: Stamps = {};
			const indexStamp = await stampOf(indexFile);
			if (indexStamp) next[indexFile] = indexStamp;
			// A renamed thread changes only the index, so every session is read again.
			const titlesChanged = !sameStamp(previous[indexFile], indexStamp);
			const { titles, skipped: indexSkipped } = indexStamp
				? await readTitles(indexFile)
				: { titles: new Map<string, string>(), skipped: 0 };

			const events: SourceEvent[] = [];
			let skipped = indexSkipped;
			const files = await Promise.all(sessionDirs.map(listSessionFiles));
			for (const file of files.flat()) {
				const stamp = await stampOf(file);
				if (stamp === undefined) continue;
				next[file] = stamp;
				if (!titlesChanged && sameStamp(previous[file], stamp)) continue;
				const head = await readFirstLine(file);
				const meta = head === null ? null : parseRecord(head);
				if (
					typeof meta === "object" &&
					meta?.kind === "meta" &&
					workspaces.relativePath(meta.cwd) === null
				)
					continue;
				const text = await readSessionText(file);
				if (text === null) {
					skipped++;
					continue;
				}
				const result = readSession(text, repo, workspaces, targetOf, titles);
				for (const event of result.events) events.push(event);
				skipped += result.skipped;
			}
			return { events, cursor: JSON.stringify({ files: next }), skipped };
		},
	};
}

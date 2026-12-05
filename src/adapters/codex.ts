import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
	type EditTarget,
	type EventOfKind,
	Iso,
	type NativeRef,
	RepoPath,
	type RepoRoot,
	type SourceEvent,
} from "../domain/events.ts";
import type { Adapter } from "./adapter.ts";

const Stamp = z.object({ size: z.number(), mtimeMs: z.number() });
type Stamp = z.infer<typeof Stamp>;
const Cursor = z.record(z.string(), Stamp);
type Cursor = z.infer<typeof Cursor>;

const Envelope = z.object({
	type: z.string(),
	payload: z
		.object({ type: z.string().optional(), role: z.string().optional() })
		.optional(),
});

type CodexRecord =
	| {
			kind: "meta";
			id: string;
			at: Iso;
			cwd: string;
			branch: string | null;
	  }
	| { kind: "user"; id: string | null; at: Iso; texts: string[] }
	| { kind: "call"; callId: string; at: Iso; patches: string[] };

const recordSchemas: Record<string, z.ZodType<CodexRecord>> = {
	session_meta: z
		.object({
			payload: z.object({
				id: z.string().min(1),
				timestamp: Iso,
				cwd: z.string().refine(path.isAbsolute),
				git: z.object({ branch: z.string().optional() }).nullish(),
			}),
		})
		.transform(({ payload: p }) => ({
			kind: "meta",
			id: p.id,
			at: p.timestamp,
			cwd: path.resolve(p.cwd),
			branch: p.git?.branch ?? null,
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
	"response_item/custom_tool_call": z
		.object({
			timestamp: Iso,
			payload: z.object({
				call_id: z.string().min(1),
				name: z.string(),
				input: z.string(),
			}),
		})
		.transform(({ timestamp, payload }) => ({
			kind: "call",
			callId: payload.call_id,
			at: timestamp,
			// Any custom tool other than apply_patch carries JavaScript, as `exec` does.
			patches: patchTexts(payload.input, payload.name !== "apply_patch"),
		})),
	"response_item/function_call": z
		.object({
			timestamp: Iso,
			payload: z.object({
				call_id: z.string().min(1),
				arguments: z.string(),
			}),
		})
		.transform(({ timestamp, payload }) => ({
			kind: "call",
			callId: payload.call_id,
			at: timestamp,
			patches: stringLeaves(parseJsonOr(payload.arguments)).flatMap((s) =>
				patchTexts(s, false),
			),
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

function stringLeaves(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (typeof value === "object" && value !== null)
		return Object.values(value).flatMap(stringLeaves);
	return [];
}

function parseRecord(line: string): CodexRecord | "malformed" | null {
	const json = parseJsonOr(line);
	const envelope = Envelope.safeParse(json);
	if (!envelope.success) return "malformed";
	const { type, payload } = envelope.data;
	const key = [type, payload?.type, payload?.type === "message" && payload.role]
		.filter(Boolean)
		.join("/");
	const schema = recordSchemas[key];
	if (schema === undefined) return null;
	const record = schema.safeParse(json);
	return record.success ? record.data : "malformed";
}

const PATCH = /\*\*\* Begin Patch[\s\S]*?\*\*\* End Patch/g;
const HEADER = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/;
const ESCAPES: Record<string, string> = {
	n: "\n",
	t: "\t",
	r: "\r",
	b: "\b",
	f: "\f",
	v: "\v",
	"0": "\0",
	"\n": "",
};

// A patch inside JavaScript sits in a string literal, so its escapes still apply.
function unescapeJs(text: string): string {
	return text.replace(
		/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g,
		(_, e: string) =>
			e.length > 1
				? String.fromCodePoint(
						Number.parseInt(e.replace(/^[ux]\{?|\}$/g, ""), 16),
					)
				: (ESCAPES[e] ?? e),
	);
}

const STRING_CONSTANT =
	/(?:const|let|var)\s+(\w+)\s*=\s*(["'`])((?:(?!\2)[^\\$\n])*)\2/g;

// Agents often write `${root}/file` in a patch, with root a string constant in the same code.
function interpolate(patch: string, code: string): string {
	const constants = new Map(
		[...code.matchAll(STRING_CONSTANT)].map(([, name, , value]) => [
			name,
			value,
		]),
	);
	return patch.replace(
		/(?<!\\)\$\{(\w+)\}/g,
		(match, name: string) => constants.get(name) ?? match,
	);
}

function patchTexts(text: string, isCode: boolean): string[] {
	return [...text.matchAll(PATCH)].map(([patch]) =>
		isCode
			? unescapeJs(interpolate(patch, text))
			: patch.includes("\n")
				? patch
				: unescapeJs(patch),
	);
}

function patchSections(patch: string): { path: string; diff: string }[] {
	const sections: { path: string; lines: string[] }[] = [];
	let current: string[] | null = null;
	for (const line of patch.split("\n")) {
		const header = HEADER.exec(line)?.[1]?.trim();
		if (header !== undefined) {
			current = [line];
			sections.push({ path: header, lines: current });
		} else if (line.startsWith("*** End Patch")) current = null;
		else current?.push(line);
	}
	// A `${...}` left in a header is a JavaScript expression this parser cannot resolve.
	return sections
		.filter((s) => !s.path.includes("${"))
		.map((s) => ({ path: s.path, diff: s.lines.join("\n") }));
}

function relativeInside(repo: RepoRoot, file: string): string | null {
	const rel = path.relative(repo, file);
	return rel.split(path.sep)[0] === ".." || path.isAbsolute(rel) ? null : rel;
}

function targetOf(repo: RepoRoot, absPath: string): EditTarget {
	const rel = relativeInside(repo, absPath);
	return rel
		? { kind: "repo", path: RepoPath.parse(rel) }
		: { kind: "outside", absPath, role: "other" };
}

function readSession(
	text: string,
	repo: RepoRoot,
	titles: Map<string, string>,
): { events: SourceEvent[]; skipped: number } {
	const lines = text.split("\n");
	const meta = parseRecord(lines[0] ?? "");
	if (meta === null || meta === "malformed" || meta.kind !== "meta")
		return { events: [], skipped: 1 };
	if (relativeInside(repo, meta.cwd) === null)
		return { events: [], skipped: 0 };

	const session: NativeRef = { source: "codex", nativeId: meta.id };
	const events: SourceEvent[] = [
		{
			kind: "session",
			repo,
			at: meta.at,
			ref: session,
			title: titles.get(meta.id) ?? null,
			branch: meta.branch,
		},
	];
	const edits = new Map<string, EventOfKind<"edit">>();
	let prompt: NativeRef | null = null;
	let skipped = 0;
	for (const [i, line] of lines.entries()) {
		if (i === 0 || line.trim() === "") continue;
		const record = parseRecord(line);
		if (record === "malformed") skipped++;
		else if (record?.kind === "user") {
			const text = record.texts.filter((t) => !isInjected(t)).join("\n");
			if (text === "") continue;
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
		} else if (record?.kind === "call") {
			for (const section of record.patches.flatMap(patchSections)) {
				const absPath = path.resolve(meta.cwd, section.path);
				const nativeId = `${record.callId}:${absPath}`;
				const existing = edits.get(nativeId);
				if (existing) {
					existing.diff = `${existing.diff}\n${section.diff}`;
					continue;
				}
				edits.set(nativeId, {
					kind: "edit",
					repo,
					at: record.at,
					ref: { source: "codex", nativeId },
					session,
					prompt,
					target: targetOf(repo, absPath),
					diff: section.diff,
				});
			}
		}
	}
	return { events: [...events, ...edits.values()], skipped };
}

// Codex adds AGENTS.md, environment, and instruction blocks as user messages.
function isInjected(text: string): boolean {
	const t = text.trim();
	return (
		t.startsWith("# AGENTS.md") ||
		/^<([a-z_]+)[^>]*>[\s\S]*<\/\1[^>]*>$/i.test(t)
	);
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
			.filter((e) => e.endsWith(".jsonl"))
			.map((e) => path.join(dir, e))
			.sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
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

function parseCursor(cursor: string | null): Cursor {
	if (cursor === null) return {};
	const parsed = Cursor.safeParse(parseJsonOr(cursor));
	return parsed.success ? parsed.data : {};
}

const sameStamp = (a: Stamp | undefined, b: Stamp | undefined): boolean =>
	a?.size === b?.size && a?.mtimeMs === b?.mtimeMs;

export function createAdapter({
	sessionsDir = path.join(os.homedir(), ".codex", "sessions"),
}: {
	sessionsDir?: string;
} = {}): Adapter {
	// Codex keeps thread names next to the sessions folder, not in the session files.
	const indexFile = path.join(path.dirname(sessionsDir), "session_index.jsonl");
	return {
		source: "codex",
		async read({ repo, cursor }) {
			const previous = parseCursor(cursor);
			const next: Cursor = {};
			const indexStamp = await stampOf(indexFile);
			if (indexStamp) next[indexFile] = indexStamp;
			// A renamed thread changes only the index, so every session is read again.
			const titlesChanged = !sameStamp(previous[indexFile], indexStamp);
			const { titles, skipped: indexSkipped } = indexStamp
				? await readTitles(indexFile)
				: { titles: new Map<string, string>(), skipped: 0 };

			const events: SourceEvent[] = [];
			let skipped = indexSkipped;
			for (const file of await listSessionFiles(sessionsDir)) {
				const stamp = await stampOf(file);
				if (stamp === undefined) continue;
				next[file] = stamp;
				if (!titlesChanged && sameStamp(previous[file], stamp)) continue;
				const result = readSession(
					await fs.readFile(file, "utf8"),
					repo,
					titles,
				);
				events.push(...result.events);
				skipped += result.skipped;
			}
			return { events, cursor: JSON.stringify(next), skipped };
		},
	};
}

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { z } from "zod";
import { RepoRoot } from "./domain/events.ts";

const run = promisify(execFile);

export type HistoryDirs = {
	t3Database: string;
	claudeProjects: string;
	codexHome: string;
};

export const defaultHistoryDirs = (): HistoryDirs => ({
	t3Database: path.join(os.homedir(), ".t3", "userdata", "statev2.sqlite"),
	claudeProjects: path.join(os.homedir(), ".claude", "projects"),
	codexHome: path.join(os.homedir(), ".codex"),
});

const Cwd = z.object({ cwd: z.string().refine(path.isAbsolute) });
const CodexMeta = z.object({
	type: z.literal("session_meta"),
	payload: Cwd,
});
const WorkspaceRow = z.object({ workspace_root: z.string() });

// The repos that any harness has worked in: the main checkout of each git
// repo that a t3code project, Claude Code project folder, or Codex session
// points into, sorted and without duplicates.
export async function discoverRepos(
	dirs: HistoryDirs = defaultHistoryDirs(),
): Promise<RepoRoot[]> {
	const candidates = new Set([
		...t3Workspaces(dirs.t3Database),
		...claudeCwds(dirs.claudeProjects),
		...codexCwds(dirs.codexHome),
	]);
	const roots = await Promise.all([...candidates].map(mainRepoRoot));
	return [...new Set(roots.filter((r) => r !== null))].sort();
}

export function t3Workspaces(databasePath: string): string[] {
	if (!fs.existsSync(databasePath)) return [];
	const db = new DatabaseSync(databasePath, { readOnly: true });
	try {
		return db
			.prepare(
				"SELECT DISTINCT workspace_root FROM projection_projects WHERE deleted_at IS NULL",
			)
			.all()
			.map((row) => WorkspaceRow.parse(row).workspace_root);
	} finally {
		db.close();
	}
}

// A project folder's name is its cwd with every "/" and "." turned into "-",
// which cannot be reversed. Every transcript in the folder records that cwd,
// so the first one found is enough.
function claudeCwds(projectsDir: string): string[] {
	return listDir(projectsDir).flatMap((folder) => {
		const dir = path.join(projectsDir, folder);
		for (const file of listDir(dir)
			.filter((f) => f.endsWith(".jsonl"))
			.sort()) {
			const cwd = claudeCwd(path.join(dir, file));
			if (cwd !== null) return [cwd];
		}
		return [];
	});
}

/** The folder a Claude Code transcript ran in, or null when no line has one yet. */
export const claudeCwd = (file: string): string | null =>
	firstLine(file, Cwd)?.cwd ?? null;

/** The folder a Codex session ran in, from its first line. */
export const codexCwd = (file: string): string | null =>
	firstLine(file, CodexMeta, 1)?.payload.cwd ?? null;

function codexCwds(codexHome: string): string[] {
	return ["sessions", "archived_sessions"].flatMap((sub) => {
		const dir = path.join(codexHome, sub);
		return listDir(dir, { recursive: true })
			.filter((f) => f.endsWith(".jsonl"))
			.flatMap((f) => {
				const cwd = codexCwd(path.join(dir, f));
				return cwd === null ? [] : [cwd];
			});
	});
}

function listDir(dir: string, options: { recursive?: boolean } = {}): string[] {
	try {
		return fs.readdirSync(dir, { encoding: "utf8", ...options });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

// The first of the file's first `maxLines` JSON lines that `schema` accepts.
// Reads in chunks, because transcripts run to tens of megabytes and the
// answer is near the top.
function firstLine<T>(
	file: string,
	schema: z.ZodType<T>,
	maxLines = Number.POSITIVE_INFINITY,
): T | null {
	let fd: number;
	try {
		fd = fs.openSync(file, "r");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
	try {
		const chunk = Buffer.alloc(1 << 16);
		let pending = "";
		let lines = 0;
		for (;;) {
			const read = fs.readSync(fd, chunk);
			pending += chunk.toString("utf8", 0, read);
			const parts = read === 0 ? [pending] : pending.split("\n");
			pending = read === 0 ? "" : (parts.pop() ?? "");
			for (const line of parts) {
				if (lines++ >= maxLines) return null;
				const parsed = schema.safeParse(parseJson(line));
				if (parsed.success) return parsed.data;
			}
			if (read === 0) return null;
		}
	} finally {
		fs.closeSync(fd);
	}
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

// The main checkout of the repo that holds `dir`, so a linked worktree
// resolves to the repo it belongs to. Null when `dir` is gone, is not in a
// git repo, or is in a bare repo.
export async function mainRepoRoot(dir: string): Promise<RepoRoot | null> {
	if (!fs.existsSync(dir)) return null;
	let commonDir: string;
	try {
		const { stdout } = await run("git", [
			"-C",
			dir,
			"rev-parse",
			"--path-format=absolute",
			"--git-common-dir",
		]);
		commonDir = stdout.trim();
	} catch {
		return null;
	}
	if (path.basename(commonDir) !== ".git") return null;
	const root = RepoRoot.safeParse(path.dirname(commonDir));
	return root.success ? root.data : null;
}

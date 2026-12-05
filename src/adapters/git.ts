import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type RepoRoot, SourceEvent } from "../domain/events.ts";
import type { Adapter, ReadResult } from "./adapter.ts";

const run = promisify(execFile);

// Every record opens with an empty field. Paths are never empty, so an empty
// field after a path list can only start the next commit.
const FORMAT = "%x00%H%x00%P%x00%aI%x00%an%x00%s";
const HEADER_FIELDS = 5;

export function createAdapter(): Adapter {
	return {
		source: "git",
		async read({ repo }) {
			const output = await log(repo);
			return { ...parseLog(repo, output), cursor: null };
		},
	};
}

async function log(repo: RepoRoot): Promise<string> {
	try {
		const { stdout } = await run(
			"git",
			[
				"-C",
				repo,
				"log",
				"--branches",
				"--remotes",
				"--tags",
				"-z",
				"--name-only",
				"--no-renames",
				"--diff-merges=first-parent",
				"--root",
				`--format=${FORMAT}`,
			],
			{ encoding: "utf8", maxBuffer: 1 << 30 },
		);
		return stdout;
	} catch (error) {
		const stderr =
			error instanceof Error && "stderr" in error ? String(error.stderr) : "";
		throw new Error(
			`Cannot read git history in ${repo}: ${stderr.trim() || String(error)}`,
		);
	}
}

function parseLog(repo: RepoRoot, output: string): Omit<ReadResult, "cursor"> {
	const fields = output.split("\0");
	const events: SourceEvent[] = [];
	let skipped = 0;
	let i = 0;
	while (i + HEADER_FIELDS < fields.length) {
		const [sha = "", parents = "", at = "", author = "", subject = ""] =
			fields.slice(i + 1, i + 1 + HEADER_FIELDS);
		const paths: string[] = [];
		i += 1 + HEADER_FIELDS;
		for (; i < fields.length && fields[i] !== ""; i++) {
			const field = fields[i] ?? "";
			paths.push(paths.length === 0 ? field.replace(/^\n/, "") : field);
		}
		const parsed = SourceEvent.safeParse({
			kind: "commit",
			repo,
			at,
			sha,
			parents: parents === "" ? [] : parents.split(" "),
			author,
			subject,
			paths,
		});
		if (parsed.success) events.push(parsed.data);
		else skipped++;
	}
	return { events, skipped };
}

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { z } from "zod";
import { compileMap } from "./resolve.ts";
import { formatMap, SystemMap, toSystemMap } from "./schema.ts";

export type Inference = {
	map: SystemMap;
	trackedFiles: number;
	costUsd: number;
	durationMs: number;
};

const ClaudeResult = z.object({
	is_error: z.boolean(),
	result: z.string().optional(),
	structured_output: z.unknown(),
	total_cost_usd: z.number(),
	duration_ms: z.number(),
});

export function trackedFiles(repo: string): string[] {
	return execFileSync("git", ["ls-files", "-z"], {
		cwd: repo,
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	})
		.split("\0")
		.filter(Boolean);
}

/** Runs `claude -p` in `repo` with read-only tools and returns a map that claims every tracked file exactly once. */
export async function inferMap(input: {
	repo: string;
	previousMap: string | null;
}): Promise<Inference> {
	const files = trackedFiles(input.repo);
	let prompt = fs.readFileSync(new URL("./prompt.md", import.meta.url), "utf8");
	if (input.previousMap !== null)
		prompt += `\nPREVIOUS_MAP:\n${input.previousMap}`;
	const stdout = await runClaude(input.repo, [
		"-p",
		prompt,
		"--model",
		"opus",
		"--effort",
		"high",
		"--no-session-persistence",
		"--permission-mode",
		"dontAsk",
		"--tools",
		"Read,Glob,Grep,Bash",
		"--allowedTools",
		"Read",
		"Glob",
		"Grep",
		"Bash(git ls-files:*)",
		"--output-format",
		"json",
		"--json-schema",
		JSON.stringify(z.toJSONSchema(SystemMap, { target: "draft-07" })),
	]);
	const result = ClaudeResult.parse(JSON.parse(stdout));
	if (result.is_error) throw new Error(`claude failed: ${result.result}`);
	const map = toSystemMap(result.structured_output);
	const { unmapped, doubleClaimed } = compileMap(map).check(files);
	if (unmapped.length > 0 || doubleClaimed.length > 0)
		throw new Error(
			[
				"the inferred map does not claim every tracked file exactly once",
				...unmapped.map((f) => `  unmapped: ${f}`),
				...doubleClaimed.map(
					(d) => `  claimed by ${d.ids.join(", ")}: ${d.path}`,
				),
			].join("\n"),
		);
	return {
		map,
		trackedFiles: files.length,
		costUsd: result.total_cost_usd,
		durationMs: result.duration_ms,
	};
}

function runClaude(cwd: string, args: string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn("claude", args, {
			cwd,
			stdio: ["ignore", "pipe", "inherit"],
		});
		let stdout = "";
		child.stdout.setEncoding("utf8").on("data", (chunk) => {
			stdout += chunk;
		});
		child.on("error", reject);
		child.on("close", (code) =>
			code === 0
				? resolve(stdout)
				: reject(new Error(`claude exited with code ${code}: ${stdout}`)),
		);
	});
}

/** Writes through a temp file and a rename, so a reader never sees half a map. */
export function writeMapFile(file: string, map: SystemMap): void {
	const temp = `${file}.${process.pid}.tmp`;
	try {
		fs.writeFileSync(temp, formatMap(map));
		fs.renameSync(temp, file);
	} catch (error) {
		fs.rmSync(temp, { force: true });
		throw error;
	}
}

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import packageJson from "../package.json" with { type: "json" };
import { inferMap, trackedFiles, writeMapFile } from "./map/infer.ts";
import { compileMap } from "./map/resolve.ts";
import { MAP_FILE, parseMap } from "./map/schema.ts";

class UsageError extends Error {}

type Command = {
	/** The words after `staithe` that select this command. */
	name: string;
	args: string;
	summary: string;
	run(argv: string[]): Promise<number>;
};

function onlyRepo(positionals: string[]): string {
	const [repo, ...rest] = positionals;
	if (repo === undefined || rest.length > 0)
		throw new UsageError("Expected exactly one <repo>.");
	return path.resolve(repo);
}

const commands: Command[] = [
	{
		name: "map infer",
		args: "<repo> [--out <file>] [--previous <file>]",
		summary: `Infer ${MAP_FILE} with claude -p. --out defaults to <repo>/${MAP_FILE}. The previous map, which keeps component ids stable, defaults to the --out file when it exists.`,
		async run(argv) {
			const { positionals, values } = parseArgs({
				args: argv,
				allowPositionals: true,
				options: { out: { type: "string" }, previous: { type: "string" } },
			});
			const repo = onlyRepo(positionals);
			const out = path.resolve(values.out ?? path.join(repo, MAP_FILE));
			const previous =
				values.previous ?? (fs.existsSync(out) ? out : undefined);
			const inference = await inferMap({
				repo,
				previousMap:
					previous === undefined ? null : fs.readFileSync(previous, "utf8"),
			});
			writeMapFile(out, inference.map);
			process.stdout.write(
				`Wrote ${out}: ${inference.map.components.length} components, ${inference.map.edges.length} edges, ${inference.trackedFiles} tracked files each claimed once. ${(inference.durationMs / 1000).toFixed(1)} s, $${inference.costUsd.toFixed(2)}${previous === undefined ? "" : `, seeded with ${previous}`}.\n`,
			);
			return 0;
		},
	},
	{
		name: "map check",
		args: "<repo> [--map <file>]",
		summary: `List tracked files that no component claims or that two components claim. --map defaults to <repo>/${MAP_FILE}.`,
		async run(argv) {
			const { positionals, values } = parseArgs({
				args: argv,
				allowPositionals: true,
				options: { map: { type: "string" } },
			});
			const repo = onlyRepo(positionals);
			const map = parseMap(
				fs.readFileSync(values.map ?? path.join(repo, MAP_FILE), "utf8"),
			);
			const files = trackedFiles(repo);
			const { unmapped, doubleClaimed } = compileMap(map).check(files);
			for (const file of unmapped) process.stdout.write(`unmapped: ${file}\n`);
			for (const { path, ids } of doubleClaimed)
				process.stdout.write(`claimed by ${ids.join(", ")}: ${path}\n`);
			process.stdout.write(
				`${files.length} tracked files, ${map.components.length} components, ${unmapped.length} unmapped, ${doubleClaimed.length} double-claimed.\n`,
			);
			return unmapped.length + doubleClaimed.length === 0 ? 0 : 1;
		},
	},
];

const usage = `Usage: staithe <command> [options]

Commands:
${commands.map((c) => `  ${c.name} ${c.args}\n      ${c.summary}\n`).join("")}
Options:
  --version  Print the version.
  --help     Print this help.
`;

function isParseArgsError(error: unknown): error is Error {
	return (
		error instanceof Error &&
		"code" in error &&
		String(error.code).startsWith("ERR_PARSE_ARGS")
	);
}

export async function main(argv: readonly string[]): Promise<number> {
	const [first] = argv;
	if (first === "--version") {
		process.stdout.write(`${packageJson.version}\n`);
		return 0;
	}
	if (first === undefined || first === "--help") {
		process.stdout.write(usage);
		return 0;
	}
	const command = commands.find((c) =>
		c.name.split(" ").every((word, i) => argv[i] === word),
	);
	if (command === undefined) {
		process.stderr.write(`Unknown command: ${argv.join(" ")}\n\n${usage}`);
		return 2;
	}
	try {
		return await command.run(argv.slice(command.name.split(" ").length));
	} catch (error) {
		if (error instanceof UsageError || isParseArgsError(error)) {
			process.stderr.write(
				`${error.message}\n\nUsage: staithe ${command.name} ${command.args}\n`,
			);
			return 2;
		}
		process.stderr.write(
			`staithe ${command.name}: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		return 1;
	}
}

if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2));
}

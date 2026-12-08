import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import packageJson from "../package.json" with { type: "json" };
import { discoverRepos } from "./discover.ts";
import { RepoRoot } from "./domain/events.ts";
import { defaultIndexPath, openStore } from "./index/store.ts";
import { formatReport, type IngestReport, ingest } from "./ingest.ts";
import { inferMap, trackedFiles, writeMapFile } from "./map/infer.ts";
import { compileMap } from "./map/resolve.ts";
import { MAP_FILE, parseMap } from "./map/schema.ts";
import { createEventHub } from "./server/events.ts";
import type { Context } from "./server/routes.ts";
import { startServer } from "./server/server.ts";
import { watchSources } from "./watch.ts";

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

// The one repo named, or every repo a harness has worked in.
async function reposToIngest(positionals: string[]): Promise<RepoRoot[]> {
	if (positionals.length > 1)
		throw new UsageError("Expected at most one <repo>.");
	const [repo] = positionals;
	return repo === undefined
		? discoverRepos()
		: [RepoRoot.parse(path.resolve(repo))];
}

// Prints an ingest's reports and returns how many failed.
async function report(
	reports: Promise<IngestReport[]>,
	repos: number,
	index: string,
): Promise<number> {
	const started = performance.now();
	const done = await reports;
	for (const report of done) process.stdout.write(`${formatReport(report)}\n`);
	process.stdout.write(
		`Ingested ${repos} repos in ${Math.round(performance.now() - started)} ms into ${index}.\n`,
	);
	return done.filter((r) => !r.ok).length;
}

const indexOption = {
	index: { type: "string", default: defaultIndexPath() },
} as const;

const commands: Command[] = [
	{
		name: "ingest",
		args: "[<repo>] [--index <file>]",
		summary:
			"Read every source for one repo, or for every repo found in t3code, Claude Code, and Codex history, into the index.",
		async run(argv) {
			const { positionals, values } = parseArgs({
				args: argv,
				allowPositionals: true,
				options: indexOption,
			});
			const repos = await reposToIngest(positionals);
			const store = openStore({ file: values.index });
			const failed = await report(
				ingest(store, repos),
				repos.length,
				values.index,
			);
			store.close();
			return failed === 0 ? 0 : 1;
		},
	},
	{
		name: "serve",
		args: "[--port <n>] [--maps <dir>] [--index <file>]",
		summary: `Ingest every discovered repo, then serve the UI and the JSON API on localhost. --maps <dir> reads <dir>/<repo folder name>.yaml in place of each repo's ${MAP_FILE}.`,
		async run(argv) {
			const { values } = parseArgs({
				args: argv,
				options: {
					...indexOption,
					port: { type: "string", default: "4477" },
					maps: { type: "string" },
				},
			});
			const port = Number(values.port);
			if (!Number.isInteger(port) || port < 0 || port > 65535)
				throw new UsageError(
					`--port must be a port number, not "${values.port}".`,
				);
			const started = performance.now();
			const roots = await discoverRepos();
			const store = openStore({ file: values.index });
			const mapsDir =
				values.maps === undefined ? null : path.resolve(values.maps);
			const context: Context = { store, repos: [] };
			const events = createEventHub();
			const watcher = watchSources({ context, hub: events, mapsDir, roots });
			// The watchers keep the process alive, so every way out of serve,
			// a failed startup included, closes them.
			try {
				await report(watcher.ready, roots.length, values.index);
				const { url, server } = await startServer(context, events, port);
				process.stdout.write(
					`Ready in ${Math.round(performance.now() - started)} ms. Serving ${context.repos.length} repos at ${url}, with the API under ${url}/api\n`,
				);
				const signal = await new Promise<NodeJS.Signals>((resolve) => {
					process.once("SIGINT", resolve);
					process.once("SIGTERM", resolve);
				});
				process.stdout.write(`Stopping on ${signal}.\n`);
				// An open /api/events stream keeps its connection busy, and
				// server.close() waits for busy connections, so end the streams first.
				events.close();
				server.close();
				return 0;
			} finally {
				await watcher.close();
				events.close();
				store.close();
			}
		},
	},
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
			// Check before the paid claude run, not after it.
			if (
				!fs
					.statSync(path.dirname(out), { throwIfNoEntry: false })
					?.isDirectory()
			)
				throw new Error(
					`The folder for --out does not exist: ${path.dirname(out)}`,
				);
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

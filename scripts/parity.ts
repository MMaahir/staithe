import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import type { Adapter } from "../src/adapters/adapter.ts";
import { RepoRoot, Source } from "../src/domain/events.ts";
import { defaultIndexPath, openStore } from "../src/index/store.ts";

const Baseline = z.object({
	measuredBy: z.string(),
	counts: z.record(z.string(), z.record(z.string(), z.number())),
});

function hasCreateAdapter(
	module: unknown,
): module is { createAdapter: () => Adapter } {
	return (
		typeof module === "object" &&
		module !== null &&
		"createAdapter" in module &&
		typeof module.createAdapter === "function"
	);
}

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: {
		index: { type: "string", default: defaultIndexPath() },
		ingest: { type: "string", multiple: true, default: [] },
	},
});
const [repoArg] = positionals;
if (repoArg === undefined) {
	process.stderr.write(
		"Usage: pnpm parity <repo> [--index <file>] [--ingest <source>]...\n",
	);
	process.exit(2);
}
const repo = RepoRoot.parse(path.resolve(repoArg));
const baselineFile = new URL(
	`./baseline/${path.basename(repo)}.json`,
	import.meta.url,
);
const baseline = fs.existsSync(baselineFile)
	? Baseline.parse(JSON.parse(fs.readFileSync(baselineFile, "utf8")))
	: null;

using store = openStore({ file: values.index });
for (const source of values.ingest.map((s) => Source.parse(s))) {
	const module: unknown = await import(`../src/adapters/${source}.ts`);
	if (!hasCreateAdapter(module))
		throw new Error(`src/adapters/${source}.ts must export createAdapter()`);
	const adapter = module.createAdapter();
	const started = performance.now();
	const result = await adapter.read({
		repo,
		cursor: store.cursor({ repo, source }),
	});
	const written = store.write(
		result.events,
		result.cursor === null
			? {}
			: { cursor: { repo, source, value: result.cursor } },
	);
	const ms = Math.round(performance.now() - started);
	process.stdout.write(
		`ingested ${source} in ${ms} ms: ${JSON.stringify({ ...written, skipped: result.skipped })}\n`,
	);
}
const indexed = new Map(
	store.counts({ repo }).map((row) => [`${row.source}/${row.kind}`, row.count]),
);
const keys = new Set([
	...indexed.keys(),
	...Object.entries(baseline?.counts ?? {}).flatMap(([source, kinds]) =>
		Object.keys(kinds).map((kind) => `${source}/${kind}`),
	),
]);

const rows = [...keys].sort().map((key) => {
	const [source = "", kind = ""] = key.split("/");
	return [
		key,
		String(indexed.get(key) ?? 0),
		String(baseline?.counts[source]?.[kind] ?? "-"),
	];
});
// After merging sessions that share tool call ids and counting each shared
// edit once. The prototype did not merge, so its session baseline is the sum.
const baselineSessions = Object.values(baseline?.counts ?? {}).reduce(
	(sum, kinds) => sum + (kinds.session ?? 0),
	0,
);
const merged = [
	[
		"merged/session",
		String(store.mergedSessions({ repo }).length),
		baseline === null ? "-" : String(baselineSessions),
	],
	["merged/edit", String(store.uniqueEdits({ repo }).length), "-"],
];
const table = [["source/kind", "index", "baseline"], ...rows, ...merged];
const widths =
	table[0]?.map((_, i) =>
		Math.max(...table.map((row) => row[i]?.length ?? 0)),
	) ?? [];
for (const row of table) {
	process.stdout.write(
		`${row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join("  ")}\n`,
	);
}
process.stdout.write(
	`\nIndex: ${values.index}\nBaseline: ${baseline?.measuredBy ?? "none for this repo"}\n`,
);

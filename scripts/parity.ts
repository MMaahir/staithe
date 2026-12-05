import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { RepoRoot } from "../src/domain/events.ts";
import { defaultIndexPath, openStore } from "../src/index/store.ts";

const Baseline = z.object({
	measuredBy: z.string(),
	counts: z.record(z.string(), z.record(z.string(), z.number())),
});

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: { index: { type: "string", default: defaultIndexPath() } },
});
const [repoArg] = positionals;
if (repoArg === undefined) {
	process.stderr.write("Usage: pnpm parity <repo> [--index <file>]\n");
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
const table = [["source/kind", "index", "baseline"], ...rows];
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

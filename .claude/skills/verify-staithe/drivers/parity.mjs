// `pnpm parity <repo>` on a fresh temp index, with every adapter this commit
// has, twice. The second ingest of each source must change nothing.

const SOURCES = ["git", "claude", "t3", "codex", "github"];
const INGESTED = /^ingested (\S+) in (\d+) ms: (\{.*\})$/;

function ingested(stdout) {
	return stdout.split("\n").flatMap((line) => {
		const m = INGESTED.exec(line);
		return m === null
			? []
			: [{ source: m[1], ms: Number(m[2]), ...JSON.parse(m[3]) }];
	});
}

export default async function parity(ctx) {
	const sources = ctx.has("src/adapters/adapter.ts")
		? SOURCES.filter((s) => ctx.has(`src/adapters/${s}.ts`))
		: [];
	const index = ctx.freshIndex("parity");
	const args = [
		"--silent",
		"parity",
		ctx.staitheRoot,
		"--index",
		index,
		...sources.flatMap((s) => ["--ingest", s]),
	];
	const first = await ctx.cli("parity-1", "pnpm", args);
	ctx.check("parity exits 0", first.code === 0, `exit ${first.code}`);
	ctx.check(
		"parity prints the count table and the temp index",
		/^source\/kind\s+index\s+baseline$/m.test(first.stdout) &&
			first.stdout.includes(`Index: ${index}`),
	);
	const one = ingested(first.stdout);
	ctx.check(
		"each adapter at this commit ingests",
		one.map((r) => r.source).join() === sources.join(),
		`adapters: ${sources.join(", ") || "none yet"}`,
	);
	if (sources.length === 0) {
		const counts = first.stdout
			.split("\n")
			.filter((l) => /^\S+\/\S+\s/.test(l) && !l.startsWith("source/kind"))
			.map((l) => l.split(/\s+/)[1]);
		// With no adapters the index is empty, so the table can have no rows.
		ctx.check(
			"a fresh index with no adapters counts zero",
			counts.every((c) => c === "0"),
			`${counts.length} rows`,
		);
		return;
	}
	ctx.check(
		"the first ingest finds events",
		one.some((r) => r.inserted > 0),
		one.map((r) => `${r.source} ${r.inserted}`).join(", "),
	);
	const second = await ctx.cli("parity-2", "pnpm", args);
	const two = ingested(second.stdout);
	ctx.check(
		"a second ingest changes nothing",
		second.code === 0 &&
			two.length === sources.length &&
			two.every((r) => r.inserted + r.updated === 0),
		two.map((r) => `${r.source} +${r.inserted} ~${r.updated}`).join(", "),
	);
	for (const r of one) {
		ctx.metric(`${r.source}.ms`, r.ms);
		ctx.metric(`${r.source}.events`, r.inserted);
	}
}

// `staithe ingest <repo>` into a fresh temp index, twice. The second run must write nothing.

const LINE =
	/^(\S+) (\S+) (\d+) ms: (\d+) new, (\d+) updated, (\d+) unchanged, (\d+) skipped$/;

function reports(stdout) {
	return stdout.split("\n").flatMap((line) => {
		const m = LINE.exec(line);
		return m === null
			? []
			: [
					{
						source: m[2],
						ms: Number(m[3]),
						inserted: Number(m[4]),
						updated: Number(m[5]),
					},
				];
	});
}

export default async function ingest(ctx) {
	const index = ctx.freshIndex("ingest");
	const args = ["src/cli.ts", "ingest", ctx.staitheRoot, "--index", index];
	const first = await ctx.cli("ingest-1", "node", args);
	const one = reports(first.stdout);
	ctx.check("first ingest exits 0", first.code === 0, `exit ${first.code}`);
	ctx.check(
		"first ingest reports every source and finds events",
		one.length >= 5 && one.some((r) => r.inserted > 0),
		one.map((r) => `${r.source} ${r.inserted}`).join(", "),
	);
	ctx.check(
		"the index is the run's temp file",
		first.stdout.includes(`into ${index}.`),
	);
	const second = await ctx.cli("ingest-2", "node", args);
	const two = reports(second.stdout);
	ctx.check(
		"second ingest writes nothing",
		second.code === 0 &&
			two.length === one.length &&
			two.every((r) => r.inserted + r.updated === 0),
		two.map((r) => `${r.source} +${r.inserted} ~${r.updated}`).join(", "),
	);
	for (const r of one) {
		ctx.metric(`${r.source}.ms`, r.ms);
		ctx.metric(`${r.source}.events`, r.inserted);
	}
	ctx.metric("firstMs", first.ms);
	ctx.metric("secondMs", second.ms);
}

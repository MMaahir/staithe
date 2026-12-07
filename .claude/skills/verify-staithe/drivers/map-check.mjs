// `staithe map check` against the skill's map: as shipped, with a component
// removed, and with a broken edge.
import fs from "node:fs";
import path from "node:path";

const SUMMARY =
	/(\d+) tracked files, (\d+) components, (\d+) unmapped, (\d+) double-claimed\./;

export default async function mapCheck(ctx) {
	const good = path.join(ctx.maps, "staithe.yaml");
	const check = (name, map) =>
		ctx.cli(name, "node", [
			"src/cli.ts",
			"map",
			"check",
			ctx.app,
			"--map",
			map,
		]);

	const clean = await check("clean", good);
	const summary = SUMMARY.exec(clean.stdout);
	ctx.check(
		"the skill's map claims every tracked file once",
		clean.code === 0 && summary?.[3] === "0" && summary?.[4] === "0",
		summary?.[0] ?? clean.stderr.trim(),
	);
	ctx.metric("trackedFiles", Number(summary?.[1] ?? -1));

	// Without the docs component, docs/plan.md has no owner.
	const text = fs.readFileSync(good, "utf8");
	const partial = path.join(ctx.state, "map-without-docs.yaml");
	fs.writeFileSync(partial, text.replace(/ {2}- id: docs\n(?: {4}.*\n)+/, ""));
	const gaps = await check("without-docs", partial);
	ctx.check(
		"a map missing a component lists the unmapped files and exits 1",
		gaps.code === 1 && gaps.stdout.includes("unmapped: docs/plan.md"),
		`exit ${gaps.code}`,
	);

	const broken = path.join(ctx.state, "map-bad-edge.yaml");
	fs.writeFileSync(broken, `${text}  - { from: cli, to: nowhere }\n`);
	const bad = await check("bad-edge", broken);
	ctx.check(
		"an edge to an unknown component fails with a readable error",
		bad.code === 1 && bad.stderr.includes('unknown component "nowhere"'),
		`exit ${bad.code}`,
	);
}

// The CLI's version, help, and unknown-command paths.
import fs from "node:fs";
import path from "node:path";

export default async function cli(ctx) {
	const { version } = JSON.parse(
		fs.readFileSync(path.join(ctx.app, "package.json"), "utf8"),
	);
	const v = await ctx.cli("version", "node", ["src/cli.ts", "--version"]);
	ctx.check(
		"--version prints package.json's version",
		v.code === 0 && v.stdout === `${version}\n`,
		JSON.stringify(v.stdout),
	);
	const help = await ctx.cli("help", "node", ["src/cli.ts", "--help"]);
	ctx.check(
		"--help prints usage",
		help.code === 0 && help.stdout.startsWith("Usage: staithe"),
	);
	const bare = await ctx.cli("no-args", "node", ["src/cli.ts"]);
	ctx.check(
		"no arguments prints the same usage",
		bare.code === 0 && bare.stdout === help.stdout,
	);
	const unknown = await ctx.cli("unknown", "node", [
		"src/cli.ts",
		"no-such-command",
	]);
	ctx.check(
		"an unknown command exits 2 with usage on stderr",
		unknown.code === 2 &&
			unknown.stderr.startsWith("Unknown") &&
			unknown.stderr.includes("Usage: staithe") &&
			unknown.stdout === "",
		`exit ${unknown.code}`,
	);
	ctx.metric("versionMs", v.ms);
}

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import packageJson from "../package.json" with { type: "json" };

const cliPath = new URL("./cli.ts", import.meta.url).pathname;
const runCli = (...args: string[]) =>
	spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8" });

test("--version prints the package version", () => {
	const result = runCli("--version");
	assert.equal(result.status, 0);
	assert.equal(result.stdout, `${packageJson.version}\n`);
});

test("an unknown argument exits with code 2 and prints usage", () => {
	const result = runCli("--nope");
	assert.equal(result.status, 2);
	assert.match(result.stderr, /Unknown argument: --nope/);
	assert.match(result.stderr, /Usage: staithe/);
});

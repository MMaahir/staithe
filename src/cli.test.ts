import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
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

test("--help lists every command", () => {
	const result = runCli("--help");
	assert.equal(result.status, 0);
	assert.match(result.stdout, /map infer <repo>/);
	assert.match(result.stdout, /map check <repo>/);
	assert.match(result.stdout, /ingest \[<repo>\]/);
	assert.match(result.stdout, /serve \[--port <n>\]/);
});

test("an unknown argument exits with code 2 and prints usage", () => {
	const result = runCli("--nope");
	assert.equal(result.status, 2);
	assert.match(result.stderr, /Unknown command: --nope/);
	assert.match(result.stderr, /Usage: staithe/);
});

test("an unknown subcommand exits with code 2", () => {
	const result = runCli("map", "draw");
	assert.equal(result.status, 2);
	assert.match(result.stderr, /Unknown command: map draw/);
});

test("map infer without exactly one repo exits with code 2 before running claude", () => {
	for (const args of [[], ["a", "b"], ["a", "--bogus"]]) {
		const result = runCli("map", "infer", ...args);
		assert.equal(result.status, 2, `map infer ${args.join(" ")}`);
		assert.match(result.stderr, /Usage: staithe map infer <repo>/);
	}
});

test("map infer exits 1 before running claude when the --out folder is missing", (t) => {
	const repo = fs.mkdtempSync(path.join(os.tmpdir(), "staithe-cli-"));
	t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
	fs.writeFileSync(path.join(repo, "README.md"), "");
	execFileSync("git", ["init", "-q"], { cwd: repo });
	execFileSync("git", ["add", "."], { cwd: repo });
	// A stand-in claude that leaves a mark, so the test sees a call without paying for one.
	const bin = path.join(repo, "bin");
	const called = path.join(repo, "claude-called");
	fs.mkdirSync(bin);
	fs.writeFileSync(
		path.join(bin, "claude"),
		`#!/bin/sh\ntouch ${called}\nexit 1\n`,
		{ mode: 0o755 },
	);
	const out = path.join(repo, "missing", "staithe.map.yaml");

	const result = spawnSync(
		process.execPath,
		[cliPath, "map", "infer", repo, "--out", out],
		{
			encoding: "utf8",
			env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
		},
	);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /folder for --out does not exist/);
	assert.equal(fs.existsSync(called), false, "claude ran");
});

test("map check exits 1 and names the files the map leaves out", (t) => {
	const repo = fs.mkdtempSync(path.join(os.tmpdir(), "staithe-cli-"));
	t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
	fs.mkdirSync(path.join(repo, "src"));
	fs.writeFileSync(path.join(repo, "src/cli.ts"), "");
	fs.writeFileSync(path.join(repo, "LICENSE"), "");
	fs.writeFileSync(
		path.join(repo, "staithe.map.yaml"),
		"components:\n  - { id: app, label: App, layer: app, globs: [src/**, staithe.map.yaml] }\nedges: []\n",
	);
	execFileSync("git", ["init", "-q"], { cwd: repo });
	execFileSync("git", ["add", "."], { cwd: repo });

	const missing = runCli("map", "check", repo);
	assert.equal(missing.status, 1);
	assert.match(missing.stdout, /^unmapped: LICENSE$/m);

	const fullMap = path.join(os.tmpdir(), `staithe-full-${process.pid}.yaml`);
	t.after(() => fs.rmSync(fullMap, { force: true }));
	fs.writeFileSync(
		fullMap,
		"components:\n  - { id: app, label: App, layer: app, globs: ['**'] }\nedges: []\n",
	);
	const full = runCli("map", "check", repo, "--map", fullMap);
	assert.equal(full.status, 0);
	assert.match(full.stdout, /3 tracked files, 1 components, 0 unmapped/);
});

test("serve exits 1 when its port is taken, without lingering", async (t) => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "staithe-home-"));
	t.after(() => fs.rmSync(home, { recursive: true, force: true }));
	// A history folder, so serve has a watcher to leave open.
	fs.mkdirSync(path.join(home, ".claude", "projects"), { recursive: true });
	const holder = net.createServer();
	t.after(() => holder.close());
	await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
	const { port } = holder.address() as net.AddressInfo;

	const result = spawnSync(
		process.execPath,
		[
			cliPath,
			"serve",
			"--port",
			String(port),
			"--index",
			path.join(home, "index.sqlite"),
		],
		{
			encoding: "utf8",
			env: { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null" },
			timeout: 5000,
		},
	);
	assert.equal(result.signal, null, "serve was still running after 5 s");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /EADDRINUSE/);
});

test("serve exits at once on SIGTERM while a page holds /api/events open", async (t) => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "staithe-home-"));
	t.after(() => fs.rmSync(home, { recursive: true, force: true }));
	const child = spawn(
		process.execPath,
		[
			cliPath,
			"serve",
			"--port",
			"0",
			"--index",
			path.join(home, "index.sqlite"),
		],
		{
			env: { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null" },
			stdio: ["ignore", "pipe", "inherit"],
		},
	);
	t.after(() => child.kill("SIGKILL"));
	const exited = new Promise<number | null>((resolve) =>
		child.once("exit", resolve),
	);
	let stdout = "";
	const url = await new Promise<string>((resolve) => {
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
			const found = stdout.match(/at (http:\/\/[^,\s]+)/)?.[1];
			if (found !== undefined) resolve(found);
		});
	});
	const events = await fetch(`${url}/api/events`);
	const reader = events.body?.getReader();
	await reader?.read();

	const started = performance.now();
	child.kill("SIGTERM");
	assert.equal(await exited, 0);
	const elapsed = performance.now() - started;
	assert.ok(elapsed < 1000, `serve took ${Math.round(elapsed)} ms to exit`);
});

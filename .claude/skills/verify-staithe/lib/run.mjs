// A run is one temp folder: `state/` holds what the run needs while Staithe is
// up (index, maps, sandbox, run.json), and `evidence/` holds the proof, which
// cleanup keeps. Every process a run starts is recorded in run.json, so
// cleanup kills those and nothing else.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SKILL_DIR = path.resolve(import.meta.dirname, "..");
const READY = /Serving (\d+) repos at (http:\/\/127\.0\.0\.1:\d+)/;
const READY_TIMEOUT_MS = 180_000;

export function git(dir, args, options = {}) {
	return execFileSync("git", ["-C", dir, ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		...options,
	}).trim();
}

/** The checkout under test: `--app`, or the git checkout holding the cwd. */
export const appRoot = (dir) =>
	git(dir ?? process.cwd(), ["rev-parse", "--show-toplevel"]);

/** The main checkout of the repo `app` belongs to. Agent history and GitHub point there. */
export const mainCheckout = (app) =>
	path.dirname(
		git(app, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
	);

/** True when the checkout has a file at `p`, or under `p` when it ends in `/`, tracked or new. */
export const hasPath = (app, p) =>
	git(app, [
		"ls-files",
		"--cached",
		"--others",
		"--exclude-standard",
		"--",
		p,
	]) !== "";

export const runPaths = (run) => ({
	state: path.join(run, "state"),
	evidence: path.join(run, "evidence"),
	file: path.join(run, "state", "run.json"),
});

export function newRun() {
	const run = fs.mkdtempSync(path.join(os.tmpdir(), "verify-staithe-"));
	const { state, evidence } = runPaths(run);
	fs.mkdirSync(state);
	fs.mkdirSync(evidence);
	return run;
}

export function readRun(run) {
	const { file } = runPaths(run);
	if (!fs.existsSync(file))
		throw new Error(
			`${file} is missing: the run was never launched, or was cleaned up.`,
		);
	return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function writeRun(run, data) {
	fs.writeFileSync(runPaths(run).file, `${JSON.stringify(data, null, 2)}\n`);
}

function step(label, command, args, { cwd, log }) {
	const started = performance.now();
	const out = fs.openSync(log, "a");
	try {
		execFileSync(command, args, { cwd, stdio: ["ignore", out, out] });
	} catch {
		throw new Error(`${label} failed. See ${log}.`);
	} finally {
		fs.closeSync(out);
	}
	return Math.round(performance.now() - started);
}

/**
 * Starts `staithe serve` on a free port with its own index and maps dir, and
 * waits until the API answers. `env` replaces HOME for a sandbox.
 */
export async function startServer(run, { role, index, maps, env = {} }) {
	const data = readRun(run);
	const log = path.join(runPaths(run).evidence, `server-${role}.log`);
	const out = fs.openSync(log, "a");
	const child = spawn(
		process.execPath,
		["src/cli.ts", "serve", "--port", "0", "--index", index, "--maps", maps],
		{
			cwd: data.app,
			detached: true,
			stdio: ["ignore", out, out],
			env: { ...process.env, ...env },
		},
	);
	fs.closeSync(out);
	child.unref();
	const proc = { role, pid: child.pid, marker: index, url: null, log };
	data.processes.push(proc);
	writeRun(run, data);

	const started = performance.now();
	let exited = null;
	child.once("exit", (code, signal) => {
		exited = signal ?? code;
	});
	for (;;) {
		const match = READY.exec(fs.readFileSync(log, "utf8"));
		if (match !== null) {
			proc.url = match[2];
			break;
		}
		if (exited !== null)
			throw new Error(
				`staithe serve (${role}) exited with ${exited} before it was ready. See ${log}.`,
			);
		if (performance.now() - started > READY_TIMEOUT_MS)
			throw new Error(
				`staithe serve (${role}) was not ready in ${READY_TIMEOUT_MS / 1000} s. See ${log}.`,
			);
		await new Promise((r) => setTimeout(r, 200));
	}
	proc.readyMs = Math.round(performance.now() - started);
	writeRun(run, data);
	return { ...proc, api: await apiState(proc.url) };
}

/** What `/api/repos` answers: `ok`, or the status and error that make the instance unusable. */
export async function apiState(url) {
	const reply = await fetch(`${url}/api/repos`);
	const text = await reply.text();
	return reply.status === 200
		? "ok"
		: `/api/repos answered ${reply.status}: ${text.slice(0, 200)}`;
}

/** Makes a run ready to drive: deps installed, UI built, and `serve` up when this commit has one. */
export async function launch({ app, run }) {
	const head = git(app, ["rev-parse", "HEAD"]);
	const { state, evidence } = runPaths(run);
	const timings = {};
	// Before the scaffold there is no package.json, and pnpm install would
	// write a default one into the checkout.
	if (
		hasPath(app, "package.json") &&
		!fs.existsSync(path.join(app, "node_modules", ".modules.yaml"))
	)
		timings.installMs = step(
			"pnpm install",
			"pnpm",
			["install", "--frozen-lockfile"],
			{ cwd: app, log: path.join(evidence, "install.log") },
		);
	if (hasPath(app, "ui/index.html"))
		timings.uiBuildMs = step("pnpm ui:build", "pnpm", ["ui:build"], {
			cwd: app,
			log: path.join(evidence, "ui-build.log"),
		});
	const maps = path.join(state, "maps");
	fs.mkdirSync(maps, { recursive: true });
	fs.copyFileSync(
		path.join(SKILL_DIR, "staithe.map.yaml"),
		path.join(maps, "staithe.yaml"),
	);
	writeRun(run, {
		app,
		head,
		staitheRoot: mainCheckout(app),
		launchedAt: new Date().toISOString(),
		timings,
		index: path.join(state, "index.sqlite"),
		maps,
		processes: [],
	});
	if (!hasPath(app, "src/server/routes.ts")) return { head, url: null };
	const proc = await startServer(run, {
		role: "main",
		index: path.join(state, "index.sqlite"),
		maps,
	});
	return { head, url: proc.url, readyMs: proc.readyMs, api: proc.api };
}

function commandOf(pid) {
	try {
		return execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
			encoding: "utf8",
		}).trim();
	} catch {
		return null;
	}
}

/** True when `proc` is still the process this run started: same pid, same index path on its command line. */
export const isOurs = (proc) =>
	commandOf(proc.pid)?.includes(proc.marker) === true;

export async function stopProcess(proc) {
	if (!isOurs(proc)) return "already gone";
	process.kill(-proc.pid, "SIGTERM");
	for (let i = 0; i < 50; i++) {
		await new Promise((r) => setTimeout(r, 100));
		if (commandOf(proc.pid) === null) return "stopped";
	}
	if (isOurs(proc)) process.kill(-proc.pid, "SIGKILL");
	return "killed";
}

/** Read-only: is this run's instance worth driving? */
export async function doctor(run) {
	const results = [];
	const check = (name, ok, detail = "") =>
		results.push({ name, ok: Boolean(ok), detail });
	const data = readRun(run);
	const head = git(data.app, ["rev-parse", "HEAD"]);
	check(
		"checkout still at the launched commit",
		head === data.head,
		`${head.slice(0, 7)} now, ${data.head.slice(0, 7)} at launch`,
	);
	check(
		"index and maps live in the run dir",
		data.index.startsWith(run) && data.maps.startsWith(run),
		data.index,
	);
	check(
		"staithe map copied",
		fs.existsSync(path.join(data.maps, "staithe.yaml")),
	);
	const main = data.processes.find((p) => p.role === "main");
	if (main === undefined) {
		check(
			"no server expected at this commit",
			!hasPath(data.app, "src/server/routes.ts"),
			"src/server/routes.ts is absent, so only CLI journeys apply",
		);
		return results;
	}
	check(
		"server process is the one this run started",
		isOurs(main),
		`pid ${main.pid}`,
	);
	const port = new URL(main.url).port;
	let listening = "";
	try {
		listening = execFileSync(
			"lsof",
			["-nP", "-a", "-p", String(main.pid), `-iTCP:${port}`, "-sTCP:LISTEN"],
			{ encoding: "utf8" },
		);
	} catch {}
	check(
		"port is held by that process",
		listening.includes(`:${port}`),
		main.url,
	);
	try {
		const api = await apiState(main.url);
		check("/api/repos answers 200", api === "ok", api === "ok" ? "" : api);
		if (api === "ok") {
			const repos = await (await fetch(`${main.url}/api/repos`)).json();
			const staithe = repos.find((r) => r.id === "staithe");
			check(
				"staithe is discovered with the run's map",
				staithe?.map?.status === "ok" && staithe.map.file.startsWith(run),
				staithe?.map?.status ?? "staithe missing",
			);
		}
	} catch (error) {
		check("/api/repos answers 200", false, error.message);
	}
	if (hasPath(data.app, "ui/index.html")) {
		const page = await fetch(`${main.url}/`).catch(() => null);
		check(
			"UI is built and served",
			page?.status === 200 &&
				page.headers.get("content-type")?.startsWith("text/html"),
			String(page?.status),
		);
	}
	return results;
}

/** Stops what the run started and deletes `state/`. `evidence/` stays. */
export async function cleanup(run) {
	const { state, evidence, file } = runPaths(run);
	const lines = [];
	if (fs.existsSync(file))
		for (const proc of readRun(run).processes)
			lines.push(`${proc.role} pid ${proc.pid}: ${await stopProcess(proc)}`);
	fs.rmSync(state, { recursive: true, force: true });
	lines.push(`removed ${state}`);
	return { lines, evidence };
}

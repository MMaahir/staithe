// The journey table, the gates that decide which journeys a checkout can run,
// and the context each driver writes its checks and evidence through.
import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { hasPath, readRun, runPaths, SKILL_DIR } from "./run.mjs";

const README = path.join(SKILL_DIR, "features", "README.md");

/**
 * Rows of the journey table in features/README.md, which is the one place the
 * gates are written: `| \`id\` | surface | \`gate\`, \`gate\` | [file](./file.md) | proves |`.
 */
export function readJourneys() {
	return fs
		.readFileSync(README, "utf8")
		.split("\n")
		.flatMap((line) => {
			const cells = line.split("|").map((c) => c.trim());
			const id = /^`([a-z-]+)`$/.exec(cells[1] ?? "")?.[1];
			const feature = /\((\.\/[^)]+\.md)\)/.exec(cells[4] ?? "")?.[1];
			if (id === undefined || feature === undefined) return [];
			return [
				{
					id,
					surface: cells[2],
					gates: [...(cells[3] ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1]),
					feature,
				},
			];
		});
}

/** Each journey with the gate files this checkout lacks. An empty `missing` means it applies. */
export const applicability = (app) =>
	readJourneys().map((j) => ({
		...j,
		missing: j.gates.filter((g) => !hasPath(app, g)),
	}));

function run(command, args, { cwd, env, timeoutMs = 300_000 }) {
	const started = performance.now();
	return new Promise((resolve) => {
		execFile(
			command,
			args,
			{
				cwd,
				env: { ...process.env, ...env },
				timeout: timeoutMs,
				maxBuffer: 64 << 20,
				encoding: "utf8",
			},
			(error, stdout, stderr) =>
				resolve({
					code: error === null ? 0 : (error.code ?? 1),
					stdout,
					stderr,
					ms: Math.round(performance.now() - started),
				}),
		);
	});
}

export function journeyContext(runDir, journey) {
	const data = readRun(runDir);
	const dir = path.join(runPaths(runDir).evidence, journey);
	fs.mkdirSync(dir, { recursive: true });
	const checks = [];
	const metrics = {};
	const main = data.processes.find((p) => p.role === "main");
	const ctx = {
		journey,
		run: runDir,
		state: runPaths(runDir).state,
		app: data.app,
		head: data.head,
		staitheRoot: data.staitheRoot,
		maps: data.maps,
		url: main?.url ?? null,
		dir,
		checks,
		metrics,
		has: (p) => hasPath(data.app, p),
		/** The run's staithe map, parsed with the checkout's own `yaml` package. */
		map() {
			const require = createRequire(path.join(data.app, "package.json"));
			return require("yaml").parse(
				fs.readFileSync(path.join(data.maps, "staithe.yaml"), "utf8"),
			);
		},
		/** Records one pass or fail. `detail` stays local and never reaches `vs report`. */
		check(name, ok, detail = "") {
			checks.push({ name, ok: Boolean(ok), detail: String(detail) });
			process.stdout.write(
				`${ok ? "PASS" : "FAIL"} ${journey}: ${name}${detail === "" ? "" : ` (${detail})`}\n`,
			);
			return Boolean(ok);
		},
		/** A count or timing. Metrics are numbers, so they are safe to post. */
		metric(name, value) {
			metrics[name] = value;
		},
		/** Runs a command in the checkout and saves its transcript as `<name>.txt`. */
		async cli(name, command, args, options = {}) {
			const result = await run(command, args, { cwd: data.app, ...options });
			fs.writeFileSync(
				path.join(dir, `${name}.txt`),
				`$ ${[command, ...args].join(" ")}\n# cwd ${options.cwd ?? data.app}\n# exit ${result.code} in ${result.ms} ms\n\n## stdout\n${result.stdout}\n## stderr\n${result.stderr}`,
			);
			return result;
		},
		/** GETs (or sends `init` to) an API path and saves the body as `<name>.json`. */
		async api(name, pathname, init = {}, base = main?.url) {
			const started = performance.now();
			const reply = await fetch(`${base}${pathname}`, init);
			const text = await reply.text();
			const ms = Math.round(performance.now() - started);
			fs.writeFileSync(path.join(dir, `${name}.json`), text);
			let body = null;
			try {
				body = JSON.parse(text);
			} catch {}
			return {
				status: reply.status,
				type: reply.headers.get("content-type") ?? "",
				body,
				text,
				ms,
			};
		},
		/** Like `api`, for a GET the journey cannot go on without: anything but 200 ends the journey. */
		async need(name, pathname) {
			const reply = await ctx.api(name, pathname);
			if (reply.status !== 200)
				throw new Error(
					`GET ${pathname} answered ${reply.status}: ${reply.text.slice(0, 200)}`,
				);
			return reply.body;
		},
		/** A fresh SQLite file in the run's state dir, so a rerun starts cold. */
		freshIndex(name) {
			const file = path.join(runPaths(runDir).state, `${name}.sqlite`);
			for (const suffix of ["", "-wal", "-shm"])
				fs.rmSync(`${file}${suffix}`, { force: true });
			return file;
		},
	};
	return ctx;
}

export function writeResult(ctx, startedAt, extra = {}) {
	const result = {
		journey: ctx.journey,
		head: ctx.head,
		startedAt,
		ms: Date.now() - Date.parse(startedAt),
		ok: ctx.checks.length > 0 && ctx.checks.every((c) => c.ok),
		checks: ctx.checks,
		metrics: ctx.metrics,
		...extra,
	};
	fs.writeFileSync(
		path.join(ctx.dir, "result.json"),
		`${JSON.stringify(result, null, 2)}\n`,
	);
	return result;
}

export function writeSkip(runDir, journey, missing) {
	const dir = path.join(runPaths(runDir).evidence, journey.id);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, "result.json"),
		`${JSON.stringify({ journey: journey.id, skipped: true, missing }, null, 2)}\n`,
	);
}

/**
 * The verdict to post: journey ids, check names, pass or fail, counts,
 * timings, and the local evidence path. Never details, titles, or prompt text.
 */
export function report(runDir) {
	const { evidence } = runPaths(runDir);
	const results = fs
		.readdirSync(evidence, { withFileTypes: true })
		.filter((d) => d.isDirectory())
		.flatMap((d) => {
			const file = path.join(evidence, d.name, "result.json");
			return fs.existsSync(file)
				? [JSON.parse(fs.readFileSync(file, "utf8"))]
				: [];
		});
	const order = readJourneys().map((j) => j.id);
	results.sort((a, b) => order.indexOf(a.journey) - order.indexOf(b.journey));
	const ran = results.filter((r) => !r.skipped);
	const head = ran[0]?.head?.slice(0, 7) ?? "unknown";
	const lines = [
		`verify-staithe at ${head}: ${ran.filter((r) => r.ok).length} of ${ran.length} journeys pass, ${results.length - ran.length} skipped by gate.`,
		"",
		"| Journey | Result | Checks | Time |",
		"| --- | --- | --- | --- |",
	];
	for (const r of results) {
		if (r.skipped) {
			lines.push(
				`| ${r.journey} | skipped | missing ${r.missing.join(", ")} | |`,
			);
			continue;
		}
		const failed = r.checks.filter((c) => !c.ok).map((c) => c.name);
		lines.push(
			`| ${r.journey} | ${r.ok ? "pass" : "FAIL"} | ${r.checks.length - failed.length}/${r.checks.length}${failed.length > 0 ? `, failed: ${failed.join("; ")}` : ""} | ${(r.ms / 1000).toFixed(1)} s |`,
		);
	}
	const metrics = ran.flatMap((r) =>
		Object.entries(r.metrics).map(([k, v]) => `${r.journey}.${k}=${v}`),
	);
	if (metrics.length > 0) lines.push("", `Metrics: ${metrics.join(", ")}`);
	lines.push("", `Evidence (local only): ${evidence}`);
	return lines.join("\n");
}

#!/usr/bin/env node
// vs: launch Staithe for verification, check it, drive journeys, report, and
// clean up. Run `vs.mjs --help` for usage.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
	applicability,
	journeyContext,
	report,
	writeResult,
	writeSkip,
} from "../lib/drive.mjs";
import {
	appRoot,
	cleanup,
	doctor,
	launch,
	newRun,
	readRun,
	runPaths,
	SKILL_DIR,
} from "../lib/run.mjs";

const usage = `Usage: vs.mjs <command> [options]

  journeys [--app <dir>]          List the journeys this checkout can run, and why others skip.
  launch [--app <dir>]            Make a run dir, install deps, build the UI, start serve. Prints RUN= and URL=.
  doctor --run <dir>              Read-only: is this run's instance worth driving?
  drive <journey...|all> --run <dir>
                                  Drive journeys and save evidence under <run>/evidence/<journey>/.
  report --run <dir>              Print the verdict to post: counts, timings, pass/fail, local paths.
  cleanup --run <dir>             Stop what the run started and delete <run>/state. Evidence stays.

--app defaults to the git checkout that holds the current directory.
`;

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: {
		app: { type: "string" },
		run: { type: "string" },
		help: { type: "boolean" },
	},
});
const [command, ...rest] = positionals;
const out = (line) => process.stdout.write(`${line}\n`);
let activeRun = values.run;

function needRun() {
	if (values.run === undefined) throw new Error("--run <dir> is required.");
	return path.resolve(values.run);
}

async function main() {
	if (values.help || command === undefined) {
		out(usage);
		return 0;
	}
	switch (command) {
		case "journeys": {
			const app = appRoot(values.app);
			out(`checkout ${app}`);
			for (const j of applicability(app))
				out(
					j.missing.length === 0
						? `run   ${j.id.padEnd(11)} ${j.surface.padEnd(4)} features/${path.basename(j.feature)}`
						: `skip  ${j.id.padEnd(11)} ${j.surface.padEnd(4)} missing ${j.missing.join(", ")}`,
				);
			return 0;
		}
		case "launch": {
			const app = appRoot(values.app);
			const run = values.run === undefined ? newRun() : needRun();
			out(`RUN=${run}`);
			const started = performance.now();
			activeRun = run;
			const { head, url, readyMs, api } = await launch({ app, run });
			out(`APP=${app}`);
			out(`HEAD=${head}`);
			out(
				url === null
					? "URL=none (no src/server/routes.ts at this commit, so only CLI journeys apply)"
					: `URL=${url}`,
			);
			out(
				`launched in ${Math.round(performance.now() - started)} ms${readyMs === undefined ? "" : `, serve ready in ${readyMs} ms`}`,
			);
			if (api === undefined || api === "ok") return 0;
			// The server stays up: CLI journeys and the sandboxed live journey can still run.
			out(`NOT USABLE: ${api}. API and UI journeys will fail on this.`);
			return 1;
		}
		case "doctor": {
			const results = await doctor(needRun());
			for (const r of results)
				out(
					`${r.ok ? "ok  " : "FAIL"} ${r.name}${r.detail === "" ? "" : ` (${r.detail})`}`,
				);
			const ok = results.every((r) => r.ok);
			out(ok ? "doctor: ok" : "doctor: FAIL");
			return ok ? 0 : 1;
		}
		case "drive": {
			const run = needRun();
			const { app } = readRun(run);
			const all = applicability(app);
			const wanted = rest.includes("all") ? all.map((j) => j.id) : rest;
			if (wanted.length === 0) throw new Error("Name a journey, or all.");
			let failed = 0;
			for (const id of wanted) {
				const journey = all.find((j) => j.id === id);
				if (journey === undefined) throw new Error(`No journey "${id}".`);
				if (journey.missing.length > 0) {
					out(`SKIP ${id}: missing ${journey.missing.join(", ")}`);
					writeSkip(run, journey, journey.missing);
					continue;
				}
				const startedAt = new Date().toISOString();
				const ctx = journeyContext(run, id);
				const driver = path.join(SKILL_DIR, "drivers", `${id}.mjs`);
				try {
					await (await import(driver)).default(ctx);
				} catch (error) {
					fs.writeFileSync(
						path.join(ctx.dir, "error.txt"),
						`${error.stack ?? error}\n`,
					);
					ctx.check("journey ran to the end", false, error.message ?? error);
				}
				const result = writeResult(ctx, startedAt);
				out(
					`${result.ok ? "PASS" : "FAIL"} ${id} in ${(result.ms / 1000).toFixed(1)} s, evidence ${ctx.dir}`,
				);
				if (!result.ok) failed++;
			}
			return failed === 0 ? 0 : 1;
		}
		case "report":
			out(report(needRun()));
			return 0;
		case "cleanup": {
			const { lines, evidence } = await cleanup(needRun());
			for (const line of lines) out(line);
			const files = fs.existsSync(evidence)
				? fs.readdirSync(evidence, { recursive: true }).length
				: 0;
			out(`evidence kept: ${evidence} (${files} entries)`);
			return 0;
		}
		default:
			out(`Unknown command: ${command}\n\n${usage}`);
			return 2;
	}
}

try {
	process.exitCode = await main();
} catch (error) {
	process.stderr.write(`vs ${command}: ${error.message}\n`);
	if (activeRun !== undefined && fs.existsSync(runPaths(activeRun).file))
		process.stderr.write(
			`Run cleanup next: vs.mjs cleanup --run ${activeRun}\n`,
		);
	process.exitCode = 1;
}

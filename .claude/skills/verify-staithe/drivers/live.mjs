// Live refresh over /api/events. Real history cannot be changed safely, so
// this journey starts a second `serve` whose HOME is a sandbox in the run
// dir: one made-up repo, `livedemo`, and one made-up Claude Code transcript.
// It then works like an agent would (a commit on a new branch, then a new
// session that edits a file) and watches the open page update without a
// reload. The made-up content is written here, not copied from real history.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { capture, launchBrowser, openPage } from "../lib/browser.mjs";
import { startServer, stopProcess } from "../lib/run.mjs";

const BRANCH = "live-check";
const PROMPT = "Live check: rename the web title.";
const UPDATE_BUDGET_MS = 2000;

const MAP = `components:
  - { id: api, label: API, layer: Server, globs: ["src/api/**"] }
  - { id: web, label: Web app, layer: Client, globs: ["src/web/**"] }
  - { id: docs, label: Docs, layer: Docs, globs: ["*.md"] }
edges:
  - { from: web, to: api, label: calls }
`;

function sandbox(state) {
	const root = path.join(state, "sandbox");
	fs.rmSync(root, { recursive: true, force: true });
	const home = path.join(root, "home");
	fs.mkdirSync(path.join(home, "Developer", "livedemo", "src", "api"), {
		recursive: true,
	});
	fs.mkdirSync(path.join(home, "Developer", "livedemo", "src", "web"));
	const repo = fs.realpathSync(path.join(home, "Developer", "livedemo"));
	const env = {
		...process.env,
		HOME: home,
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
	};
	const git = (...args) =>
		execFileSync(
			"git",
			[
				"-C",
				repo,
				"-c",
				"user.name=verify-staithe",
				"-c",
				"user.email=verify-staithe@example.invalid",
				...args,
			],
			{ env, stdio: "ignore" },
		);
	const write = (file, text) => fs.writeFileSync(path.join(repo, file), text);
	write("README.md", "# livedemo\n");
	write("src/api/server.ts", "export const port = 8080;\n");
	write("src/web/app.tsx", 'export const title = "Demo";\n');
	git("init", "-q", "-b", "main");
	git("add", ".");
	git("commit", "-q", "-m", "Start the demo");

	const projects = path.join(
		home,
		".claude",
		"projects",
		repo.replace(/[/.]/g, "-"),
	);
	fs.mkdirSync(projects, { recursive: true });
	const line = (session, branch, at, extra) =>
		JSON.stringify({
			cwd: repo,
			sessionId: session,
			gitBranch: branch,
			timestamp: at,
			...extra,
		});
	fs.writeFileSync(
		path.join(projects, "vs-seed.jsonl"),
		`${line("vs-seed", "main", new Date(Date.now() - 3600_000).toISOString(), {
			type: "user",
			uuid: "vs-seed-p1",
			message: { role: "user", content: "Start the demo." },
		})}\n`,
	);
	const maps = path.join(root, "maps");
	fs.mkdirSync(maps);
	fs.writeFileSync(path.join(maps, "livedemo.yaml"), MAP);

	return {
		home,
		maps,
		index: path.join(root, "index.sqlite"),
		commitOnBranch() {
			git("checkout", "-q", "-b", BRANCH);
			write("src/api/server.ts", "export const port = 8081;\n");
			git("commit", "-q", "-am", "Move the API port");
		},
		startSession() {
			const at = new Date().toISOString();
			fs.writeFileSync(
				path.join(projects, "vs-live.jsonl"),
				[
					line("vs-live", BRANCH, at, {
						type: "user",
						uuid: "vs-live-p1",
						message: { role: "user", content: PROMPT },
					}),
					line("vs-live", BRANCH, at, {
						type: "assistant",
						uuid: "vs-live-a1",
						message: {
							role: "assistant",
							content: [
								{
									type: "tool_use",
									id: "toolu_vs_live",
									name: "Edit",
									input: {
										file_path: path.join(repo, "src/web/app.tsx"),
										old_string: '"Demo"',
										new_string: '"Live demo"',
									},
								},
							],
						},
					}),
				]
					.map((l) => `${l}\n`)
					.join(""),
			);
		},
	};
}

export default async function live(ctx) {
	const box = sandbox(ctx.state);
	const server = await startServer(ctx.run, {
		role: "sandbox",
		index: box.index,
		maps: box.maps,
		env: { HOME: box.home },
	});
	ctx.metric("sandboxReadyMs", server.readyMs);
	if (
		!ctx.check(
			"the sandbox server's API answers",
			server.api === "ok",
			server.api,
		)
	) {
		await stopProcess(server);
		return;
	}
	const browser = await launchBrowser();
	const errors = [];
	try {
		const page = await openPage(browser, errors);
		await page.goto(`${server.url}/?repo=livedemo&days=all`);
		await page.waitForSelector(".node");
		ctx.check(
			"the sandbox repo's map renders",
			(await page.locator(".node").count()) === 3,
		);
		await page.evaluate(() => {
			window.__vsNoReload = true;
		});
		await capture(page, ctx.dir, "1-before", "main");

		const row = page.locator(".row", { hasText: BRANCH });
		const t0 = Date.now();
		box.commitOnBranch();
		await row.waitFor({ timeout: 10_000 });
		const branchMs = Date.now() - t0;
		ctx.metric("branchShownMs", branchMs);
		ctx.check(
			`a commit on a new branch shows in the list within ${UPDATE_BUDGET_MS} ms`,
			branchMs <= UPDATE_BUDGET_MS,
			`${branchMs} ms`,
		);
		await row.hover();
		const lit = await page
			.locator(".node.lit")
			.evaluateAll((ns) => ns.map((n) => n.getAttribute("aria-label")));
		ctx.check(
			"the new branch lights the component it changed",
			lit.length === 1 && lit[0] === "API, Server",
			lit.join("; "),
		);
		await capture(page, ctx.dir, "2-branch-appears", "main");

		const drilldown = ctx.has("ui/change-set/ChangeSetView.tsx");
		let refetch = null;
		if (drilldown) {
			await row.click();
			await page.waitForSelector(".cs-header h1");
		} else
			refetch = page.waitForRequest(
				(r) => r.url().includes("/api/repos/livedemo/change-sets"),
				{ timeout: 10_000 },
			);
		const t1 = Date.now();
		box.startSession();
		if (drilldown)
			await page
				.locator(".prompt-text", { hasText: PROMPT })
				.waitFor({ timeout: 10_000 });
		else await refetch;
		const sessionMs = Date.now() - t1;
		ctx.metric("sessionShownMs", sessionMs);
		ctx.check(
			drilldown
				? `a new session shows in the open drilldown within ${UPDATE_BUDGET_MS} ms`
				: `a new session makes the page refetch within ${UPDATE_BUDGET_MS} ms`,
			sessionMs <= UPDATE_BUDGET_MS,
			`${sessionMs} ms`,
		);
		const sets = (
			await ctx.api(
				"sandbox-change-sets",
				"/api/repos/livedemo/change-sets",
				{},
				server.url,
			)
		).body;
		const branch = sets.find((c) => c.kind === "branch" && c.branch === BRANCH);
		ctx.check(
			"the API links the new session to the branch",
			branch?.sessionCount === 1,
			`${branch?.sessionCount} sessions`,
		);
		ctx.check(
			"the page never reloaded",
			await page.evaluate(() => window.__vsNoReload === true),
		);
		await capture(page, ctx.dir, "3-session-appears", "main");
		ctx.check(
			"no page or console errors",
			errors.length === 0,
			errors.join("; "),
		);
	} finally {
		await browser.close();
		await stopProcess(server);
	}
}

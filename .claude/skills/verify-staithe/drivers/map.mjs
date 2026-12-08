// The map home screen for staithe: nodes from the run's map, a PR row that
// lights exactly its components, and a node that filters the list.
import {
	capture,
	launchBrowser,
	nodeNames,
	openPage,
} from "../lib/browser.mjs";

export default async function map(ctx) {
	const systemMap = ctx.map();
	const names = nodeNames(systemMap);
	const sets = await ctx.need("change-sets", "/api/repos/staithe/change-sets");
	const pr = sets
		.filter((c) => c.kind === "pull_request" && c.components.length > 1)
		.sort((a, b) => b.components.length - a.components.length)[0];
	const browser = await launchBrowser();
	const errors = [];
	try {
		const page = await openPage(browser, errors);
		await page.goto(`${ctx.url}/?repo=staithe&days=all`);
		await page.waitForSelector(".node");
		ctx.check(
			"one node per map component",
			(await page.locator(".node").count()) === systemMap.components.length,
		);
		const rows = await page.locator(".row").count();
		ctx.check("change sets are listed", rows > 0, `${rows} rows`);
		ctx.metric("rows", rows);
		if (pr === undefined) {
			ctx.check("a PR with two or more components exists", false);
			return;
		}

		const row = page.locator(".row", {
			has: page.locator(`.number:text-is("#${pr.number}")`),
		});
		await row.hover();
		const lit = await page
			.locator(".node.lit")
			.evaluateAll((ns) => ns.map((n) => n.getAttribute("aria-label")));
		const expected = pr.components.map((id) => names.get(id));
		ctx.check(
			"pointing at a PR lights exactly its components",
			lit.length === expected.length && expected.every((n) => lit.includes(n)),
			`#${pr.number}: ${lit.length} lit, ${expected.length} expected`,
		);
		ctx.check(
			"the focus bar names the PR",
			(await page.locator(".focus-title").textContent())?.startsWith(
				`#${pr.number}`,
			),
		);
		await capture(page, ctx.dir, "1-hover-pr", "main");

		const component = pr.components[0];
		await page.mouse.move(5, 895);
		await page.locator(`.node[aria-label="${names.get(component)}"]`).click();
		await page.waitForFunction(
			(id) => location.search.includes(`component=${id}`),
			component,
		);
		const touching = sets.filter((c) => c.components.includes(component));
		const filtered = await page.locator(".row").count();
		ctx.check(
			"picking a component filters the list to the change sets that touched it",
			filtered === touching.length,
			`${component}: ${filtered} rows, API says ${touching.length}`,
		);
		await capture(page, ctx.dir, "2-pick-component", "main");

		await page.keyboard.press("Escape");
		await page.waitForFunction(() => !location.search.includes("component="));
		ctx.check(
			"Escape clears the pick",
			(await page.locator(".node[aria-pressed=true]").count()) === 0 &&
				(await page.locator(".row").count()) === rows,
		);
		ctx.check(
			"no page or console errors",
			errors.length === 0,
			errors.join("; "),
		);
	} finally {
		await browser.close();
	}
}

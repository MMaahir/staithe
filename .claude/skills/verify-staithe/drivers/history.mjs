// The history tab: one row per component with a mark per change set, and a
// mark that opens its drilldown.
import {
	capture,
	launchBrowser,
	nodeNames,
	openPage,
} from "../lib/browser.mjs";

export default async function history(ctx) {
	const systemMap = ctx.map();
	const labels = nodeNames(systemMap);
	const sets = await ctx.need("change-sets", "/api/repos/staithe/change-sets");
	const touching = (id) => sets.filter((c) => c.components.includes(id));
	const busiest = systemMap.components
		.map((c) => c.id)
		.sort((a, b) => touching(b).length - touching(a).length)[0];
	const label = systemMap.components.find((c) => c.id === busiest).label;
	const browser = await launchBrowser();
	const errors = [];
	try {
		const page = await openPage(browser, errors);
		const started = performance.now();
		await page.goto(`${ctx.url}/?repo=staithe&view=history&days=all`);
		const rowNames = page.locator(".history-row:not(.unmapped) .history-name");
		await rowNames.nth(systemMap.components.length - 1).waitFor();
		await page.locator(".history-row .mark").first().waitFor();
		ctx.metric("renderMs", Math.round(performance.now() - started));
		const names = await rowNames.allTextContents();
		ctx.check(
			"one row per map component",
			names.length === systemMap.components.length &&
				systemMap.components.every((c) => names.includes(c.label)),
			`${names.length} rows`,
		);
		const row = page.locator(".history-row", {
			has: page.locator(`.history-name:text-is("${label}")`),
		});
		const marks = await row.locator(".mark").count();
		ctx.check(
			"the busiest component has one mark per change set that touched it",
			marks === touching(busiest).length,
			`${labels.get(busiest)}: ${marks} marks, API says ${touching(busiest).length}`,
		);
		ctx.metric("marks", await page.locator(".mark").count());
		await capture(page, ctx.dir, "1-history", ".history");

		// Marks overlap where change sets are close in time. Use one that is on top at its own centre.
		await row.scrollIntoViewIfNeeded();
		const topmost = await row.locator(".mark").evaluateAll((els) =>
			els.findIndex((el) => {
				const r = el.getBoundingClientRect();
				return (
					document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) ===
					el
				);
			}),
		);
		if (!ctx.check("a mark is uncovered and clickable", topmost >= 0)) return;
		const mark = row.locator(".mark").nth(topmost);
		await mark.hover();
		ctx.check(
			"hovering a mark shows its tooltip",
			await page.locator(".history-tip").isVisible(),
		);
		await mark.click();
		await page.waitForSelector(".cs-header h1");
		const opened = new URL(page.url()).searchParams.get("cs");
		ctx.check(
			"clicking a mark opens that change set",
			touching(busiest).some((c) => c.id === opened),
			opened,
		);
		await capture(page, ctx.dir, "2-mark-opens-drilldown", "main.drill");
		await page.goBack();
		await page.waitForSelector(".history:not([hidden]) .history-row");
		ctx.check(
			"browser back returns to the history tab",
			new URL(page.url()).searchParams.get("view") === "history",
		);
		await page.locator("fieldset.tabs button", { hasText: "Map" }).click();
		await page.waitForSelector("main:not([hidden]) .node");
		ctx.check(
			"the Map tab switches back to the map",
			!page.url().includes("view=history"),
		);
		// A component picked in a drilldown opened from History must show the
		// filtered map, since the History tab does not filter by component.
		await page.locator("fieldset.tabs button", { hasText: "History" }).click();
		await page.waitForSelector(".history:not([hidden]) .history-row .mark");
		await mark.click();
		const lit = page.locator(".mini .node.lit").first();
		await lit.waitFor();
		await lit.click();
		await page.waitForSelector("main:not([hidden]) .node");
		const picked = new URL(page.url()).searchParams;
		ctx.check(
			"picking a component in a drilldown from History shows the map filtered to it",
			picked.get("component") !== null && picked.get("view") !== "history",
			`component=${picked.get("component")} view=${picked.get("view") ?? "map"}`,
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

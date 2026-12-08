// The change-set drilldown: open a PR from the map list, check it against the
// API, reload, open a diff, and leave with Escape.
import { capture, launchBrowser, openPage } from "../lib/browser.mjs";

export default async function changeSet(ctx) {
	const sets = await ctx.need("change-sets", "/api/repos/staithe/change-sets");
	const pr = sets
		.filter((c) => c.kind === "pull_request" && c.sessionCount > 0)
		.sort(
			(a, b) =>
				b.sessionCount - a.sessionCount ||
				b.components.length - a.components.length,
		)[0];
	if (pr === undefined) {
		ctx.check("a staithe PR with a linked session exists", false);
		return;
	}
	const detail = await ctx.need(
		"change-set-detail",
		`/api/change-sets/${pr.id}`,
	);
	const browser = await launchBrowser();
	const errors = [];
	try {
		const page = await openPage(browser, errors);
		await page.goto(`${ctx.url}/?repo=staithe&days=all`);
		await page.waitForSelector(".node");
		await page
			.locator(".row", {
				has: page.locator(`.number:text-is("#${pr.number}")`),
			})
			.click();
		await page.waitForSelector(".cs-header h1");
		ctx.check(
			"clicking a PR row opens its drilldown and puts it in the URL",
			new URL(page.url()).searchParams.get("cs") === pr.id,
			pr.id,
		);
		ctx.check(
			"the heading is the PR title",
			(await page.locator(".cs-header h1").textContent())?.trim() ===
				detail.title,
		);
		await page.waitForSelector(".session");
		const sessions = await page.locator(".sessions .session").count();
		ctx.check(
			"one session block per linked session",
			sessions === detail.sessions.length,
			`${sessions} shown, ${detail.sessions.length} in the API`,
		);
		ctx.metric("sessions", sessions);
		ctx.metric("prompts", await page.locator(".prompt").count());
		const lit = await page.locator(".mini .node.lit").count();
		ctx.check(
			"the mini map lights the PR's components",
			lit === pr.components.length,
			`${lit} lit, ${pr.components.length} expected`,
		);
		await capture(page, ctx.dir, "1-drilldown", "main.drill");

		const changes = page.locator(".prompt .changes > summary").first();
		if ((await changes.count()) > 0) {
			await changes.click();
			await page.locator(".prompt .changes .file > summary").first().click();
			const diff = page.locator(".diff, .no-diff").first();
			await diff.waitFor();
			ctx.check("a prompt's file opens to its diff", await diff.isVisible());
			await diff.scrollIntoViewIfNeeded();
			await capture(page, ctx.dir, "2-diff-open", "main.drill");
		}

		await page.reload();
		await page.waitForSelector(".cs-header h1");
		ctx.check("a reload keeps the drilldown", page.url().includes("cs="));
		await page.keyboard.press("Escape");
		await page.waitForSelector("main:not([hidden]) .node");
		ctx.check(
			"Escape returns to the map",
			!new URL(page.url()).searchParams.has("cs"),
		);
		await page.goBack();
		await page.waitForSelector(".cs-header h1");
		ctx.check(
			"browser back reopens the drilldown",
			new URL(page.url()).searchParams.get("cs") === pr.id,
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

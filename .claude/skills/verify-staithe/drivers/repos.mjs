// The all-repos screen: one row per discovered repo, and a row that opens
// that repo's map. Rows other than staithe are masked in the screenshot, and
// no other repo is named in checks or details.
import { launchBrowser, openPage } from "../lib/browser.mjs";

export default async function repos(ctx) {
	const all = await ctx.need("repos", "/api/repos");
	const browser = await launchBrowser();
	const errors = [];
	try {
		const page = await openPage(browser, errors);
		await page.goto(`${ctx.url}/`);
		await page.waitForSelector(".repo");
		const rows = await page.locator(".repo").count();
		ctx.check(
			"one row per repo in /api/repos",
			rows === all.length,
			`${rows} rows, ${all.length} in the API`,
		);
		ctx.metric("repos", rows);
		const staithe = page.locator(".repo", {
			has: page.locator(".name", { hasText: /^staithe$/ }),
		});
		ctx.check("staithe has a row", (await staithe.count()) === 1);
		await page.screenshot({
			path: `${ctx.dir}/1-repos.png`,
			mask: [
				page.locator(".repo", {
					hasNot: page.locator(".name", { hasText: /^staithe$/ }),
				}),
			],
		});

		await staithe.locator(".name").click();
		await page.waitForSelector("main:not([hidden]) .node");
		ctx.check(
			"clicking the name opens that repo's map",
			new URL(page.url()).searchParams.get("repo") === "staithe" &&
				(await page.inputValue(".picker select")) === "staithe",
		);
		await page.locator("header .crumb").click();
		await page.waitForSelector(".repo");
		ctx.check(
			"the All repos crumb returns to the list",
			new URL(page.url()).search === "",
		);
		await page.goBack();
		await page.waitForSelector("main:not([hidden]) .node");
		ctx.check(
			"browser back returns to the map",
			new URL(page.url()).searchParams.get("repo") === "staithe",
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

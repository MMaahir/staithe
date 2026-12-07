// playwright-core lives in a cache outside every checkout, so no PR's
// dependencies change and every commit in the stack can be driven.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const VERSION = "1.65.0";
const CHROME =
	process.env.VS_CHROME ??
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function playwrightDir() {
	const cache = process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache");
	const dir = path.join(cache, "verify-staithe", `playwright-core-${VERSION}`);
	if (fs.existsSync(path.join(dir, "node_modules", "playwright-core")))
		return dir;
	// Install beside the target and rename, so parallel runs never see half an install.
	fs.mkdirSync(path.dirname(dir), { recursive: true });
	const tmp = fs.mkdtempSync(`${dir}.tmp-`);
	execFileSync(
		"npm",
		[
			"install",
			"--prefix",
			tmp,
			"--no-audit",
			"--no-fund",
			"--no-package-lock",
			`playwright-core@${VERSION}`,
		],
		{ stdio: "ignore" },
	);
	try {
		fs.renameSync(tmp, dir);
	} catch {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
	return dir;
}

export async function launchBrowser() {
	const require = createRequire(path.join(playwrightDir(), "package.json"));
	const { chromium } = require("playwright-core");
	return chromium.launch({ executablePath: CHROME });
}

/** A 1440 x 900 page that records page errors and console errors into `errors`. */
export async function openPage(browser, errors, options = {}) {
	const page = await browser.newPage({
		viewport: { width: 1440, height: 900 },
		...options,
	});
	// A stuck selector should fail the journey quickly, not after Playwright's 30 s default.
	page.setDefaultTimeout(10_000);
	page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
	page.on("console", (m) => {
		if (m.type() === "error") errors.push(`console: ${m.text()}`);
	});
	return page;
}

/** Saves a screenshot and an ARIA snapshot of `selector` under `dir`. */
export async function capture(page, dir, name, selector = "body", shot = {}) {
	await page.screenshot({ path: path.join(dir, `${name}.png`), ...shot });
	const aria = await page.locator(selector).first().ariaSnapshot();
	fs.writeFileSync(path.join(dir, `${name}.aria.txt`), `${aria}\n`);
}

/** `label, layer` for each component id in a map, as the map's nodes name themselves. */
export const nodeNames = (map) =>
	new Map(map.components.map((c) => [c.id, `${c.label}, ${c.layer}`]));

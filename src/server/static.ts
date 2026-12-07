import fs from "node:fs";
import path from "node:path";

/** Where `pnpm ui:build` writes the UI. */
export const UI_DIST = path.resolve(import.meta.dirname, "../../ui/dist");

const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".json": "application/json; charset=utf-8",
	".png": "image/png",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
};

// Read errors that mean the path names no file. "/index.html/x.js" gives
// ENOTDIR and a name over 255 bytes gives ENAMETOOLONG.
const NOT_A_FILE = new Set(["ENOENT", "EISDIR", "ENOTDIR", "ENAMETOOLONG"]);

export type StaticReply = {
	status: number;
	type: string;
	body: string | Buffer;
};

/** The built UI file for `pathname`, with `/` meaning `index.html`. */
export function staticFile(dist: string, pathname: string): StaticReply {
	const relative = pathname === "/" ? "index.html" : pathname.slice(1);
	const file = path.resolve(dist, relative);
	const type = TYPES[path.extname(file)];
	if (!file.startsWith(dist + path.sep) || type === undefined)
		return notFound(pathname);
	try {
		return { status: 200, type, body: fs.readFileSync(file) };
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code ?? "";
		if (!NOT_A_FILE.has(code)) throw error;
		if (relative === "index.html")
			return {
				status: 404,
				type: "text/plain; charset=utf-8",
				body: `The UI is not built. Run pnpm ui:build, then reload.\n`,
			};
		return notFound(pathname);
	}
}

const notFound = (pathname: string): StaticReply => ({
	status: 404,
	type: "text/plain; charset=utf-8",
	body: `No file at ${pathname}.\n`,
});

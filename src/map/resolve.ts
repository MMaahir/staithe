import type { ComponentId, SystemMap } from "./schema.ts";

export type FileCheck = {
	unmapped: string[];
	doubleClaimed: { path: string; ids: ComponentId[] }[];
};

export type MapResolver = {
	/** The component that claims `path`, the first one in map order if several do. */
	resolve(path: string): ComponentId | null;
	/** Tracked files that no component claims, or that two or more claim. */
	check(files: readonly string[]): FileCheck;
};

export function compileMap(map: SystemMap): MapResolver {
	const compiled = map.components.map((c) => ({
		id: c.id,
		patterns: c.globs.map(compileGlob),
	}));
	const claims = (path: string) =>
		compiled
			.filter((c) => c.patterns.some((p) => p.test(path)))
			.map((c) => c.id);
	return {
		resolve: (path) => claims(path)[0] ?? null,
		check(files) {
			const result: FileCheck = { unmapped: [], doubleClaimed: [] };
			for (const path of files) {
				const ids = claims(path);
				if (ids.length === 0) result.unmapped.push(path);
				if (ids.length > 1) result.doubleClaimed.push({ path, ids });
			}
			return result;
		},
	};
}

/** `*` stays within one path segment, `**` crosses segments, `{a,b}` picks one alternative. Every other character is literal. */
export function compileGlob(glob: string): RegExp {
	return new RegExp(`^${globSource(glob)}$`);
}

function globSource(glob: string): string {
	let out = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob.charAt(i);
		if (c === "*" && glob.charAt(i + 1) === "*") {
			i++;
			if (glob.charAt(i + 1) === "/") {
				i++;
				out += "(?:.*/)?";
			} else out += ".*";
		} else if (c === "*") out += "[^/]*";
		else if (c === "{" && braceEnd(glob, i) !== -1) {
			const end = braceEnd(glob, i);
			out += `(?:${splitAlternatives(glob.slice(i + 1, end))
				.map(globSource)
				.join("|")})`;
			i = end;
		} else out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	}
	return out;
}

function braceEnd(glob: string, open: number): number {
	let depth = 0;
	for (let i = open; i < glob.length; i++) {
		if (glob[i] === "{") depth++;
		if (glob[i] === "}" && --depth === 0) return i;
	}
	return -1;
}

function splitAlternatives(body: string): string[] {
	const alternatives = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < body.length; i++) {
		if (body[i] === "{") depth++;
		if (body[i] === "}") depth--;
		if (body[i] === "," && depth === 0) {
			alternatives.push(body.slice(start, i));
			start = i + 1;
		}
	}
	alternatives.push(body.slice(start));
	return alternatives;
}

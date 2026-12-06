import type { Adapter } from "./adapters/adapter.ts";
import { createAdapter as createClaude } from "./adapters/claude.ts";
import { createAdapter as createCodex } from "./adapters/codex.ts";
import { createAdapter as createGit } from "./adapters/git.ts";
import { createAdapter as createGitHub } from "./adapters/github.ts";
import { createAdapter as createT3 } from "./adapters/t3.ts";
import type { RepoRoot, Source } from "./domain/events.ts";
import type { Store, WriteResult } from "./index/store.ts";

export type IngestReport = {
	repo: RepoRoot;
	source: Source;
	ms: number;
} & (
	| { ok: true; written: WriteResult; skipped: number }
	| { ok: false; error: string }
);

export const defaultAdapters = (): Adapter[] => [
	createGit(),
	createGitHub(),
	createT3(),
	createClaude(),
	createCodex(),
];

// Runs every adapter for every repo and writes what they read. Repos run
// concurrently, so one repo's `gh` and `git` calls overlap another's file
// reads. A failing adapter is reported and does not stop the others.
export async function ingest(
	store: Store,
	repos: readonly RepoRoot[],
	adapters: readonly Adapter[] = defaultAdapters(),
): Promise<IngestReport[]> {
	const perRepo = await Promise.all(
		repos.map(async (repo) => {
			const reports: IngestReport[] = [];
			for (const adapter of adapters) {
				const { source } = adapter;
				const started = performance.now();
				const ms = () => Math.round(performance.now() - started);
				try {
					const result = await adapter.read({
						repo,
						cursor: store.cursor({ repo, source }),
					});
					const written = store.write(
						result.events,
						result.cursor === null
							? {}
							: { cursor: { repo, source, value: result.cursor } },
					);
					reports.push({
						repo,
						source,
						ms: ms(),
						ok: true,
						written,
						skipped: result.skipped,
					});
				} catch (error) {
					reports.push({
						repo,
						source,
						ms: ms(),
						ok: false,
						error: error instanceof Error ? error.message : String(error),
					});
				}
			}
			return reports;
		}),
	);
	return perRepo.flat();
}

export function formatReport(report: IngestReport): string {
	const head = `${report.repo} ${report.source} ${report.ms} ms`;
	return report.ok
		? `${head}: ${report.written.inserted} new, ${report.written.updated} updated, ${report.written.unchanged} unchanged, ${report.skipped} skipped`
		: `${head}: failed: ${report.error}`;
}

import type { RepoRoot, Source, SourceEvent } from "../domain/events.ts";

export type ReadResult = {
	events: SourceEvent[];
	cursor: string | null;
	skipped: number;
};

export interface Adapter {
	readonly source: Source;
	read(input: { repo: RepoRoot; cursor: string | null }): Promise<ReadResult>;
}

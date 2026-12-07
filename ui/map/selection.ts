/** What the selection logic needs from a change set. API summaries fit it. */
export type Touching = {
	id: string;
	kind: "pull_request" | "branch" | "direct";
	components: readonly string[];
	pathCount: number;
};

/** What the person pointed at. Hover wins over the sticky selection. */
export type Selection = {
	changeSet: string | null;
	hover: string | null;
	component: string | null;
};

export const NO_SELECTION: Selection = {
	changeSet: null,
	hover: null,
	component: null,
};

export type Grouped<T> = {
	pullRequests: T[];
	branches: T[];
	direct: T[];
	/** Branches with no paths, left out unless asked for. */
	hiddenBranches: number;
};

/**
 * The list beside the map: change sets that touched `component` when one is
 * picked, grouped PRs first, then branches, then direct commits, each in the
 * order given.
 */
export function groupChangeSets<T extends Touching>(
	changeSets: readonly T[],
	{
		component,
		showEmptyBranches,
	}: { component: string | null; showEmptyBranches: boolean },
): Grouped<T> {
	const grouped: Grouped<T> = {
		pullRequests: [],
		branches: [],
		direct: [],
		hiddenBranches: 0,
	};
	for (const cs of changeSets) {
		if (component !== null && !cs.components.includes(component)) continue;
		if (cs.kind === "pull_request") grouped.pullRequests.push(cs);
		else if (cs.kind === "direct") grouped.direct.push(cs);
		else if (cs.pathCount > 0 || showEmptyBranches) grouped.branches.push(cs);
		else grouped.hiddenBranches++;
	}
	return grouped;
}

/** The change set the map shows: the hovered one, else the selected one, if the list still holds it. */
export function activeChangeSet<T extends Touching>(
	visible: readonly T[],
	selection: Selection,
): T | null {
	const find = (id: string | null) =>
		id === null ? undefined : visible.find((cs) => cs.id === id);
	return find(selection.hover) ?? find(selection.changeSet) ?? null;
}

export type NodeState = {
	lit: boolean;
	dimmed: boolean;
	picked: boolean;
};

/**
 * How each component draws. With a change set active, exactly the components
 * it touched are lit and the rest are dimmed. Otherwise nothing is lit or
 * dimmed, and the picked component is marked.
 */
export function nodeStates(
	componentIds: readonly string[],
	active: Touching | null,
	pickedComponent: string | null,
): Map<string, NodeState> {
	const lit = new Set(active?.components ?? []);
	return new Map(
		componentIds.map((id) => [
			id,
			{
				lit: lit.has(id),
				dimmed: active !== null && !lit.has(id),
				picked: id === pickedComponent,
			},
		]),
	);
}

/** An edge stays at full strength only when nothing is active or both its ends are lit. */
export function edgeDimmed(
	edge: { from: string; to: string },
	active: Touching | null,
): boolean {
	return (
		active !== null &&
		!(
			active.components.includes(edge.from) &&
			active.components.includes(edge.to)
		)
	);
}

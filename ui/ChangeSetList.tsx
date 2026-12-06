import type { ChangeSetSummary } from "./api.ts";
import type { Grouped } from "./map/selection.ts";

const day = new Intl.DateTimeFormat(undefined, {
	day: "numeric",
	month: "short",
});
const formatDay = (iso: string) => day.format(new Date(iso));

const plural = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;

function Meta({ cs }: { cs: ChangeSetSummary }) {
	const parts =
		cs.components.length > 0
			? [plural(cs.components.length, "component")]
			: [plural(cs.pathCount, "file")];
	switch (cs.kind) {
		case "pull_request":
			return (
				<span className="meta">
					<span className={`state ${cs.state}`}>{cs.state}</span>
					{cs.mergedAt !== null && <span>{formatDay(cs.mergedAt)}</span>}
					{cs.mergedAt === null && <span>active {formatDay(cs.span.end)}</span>}
					<span>{parts.join(" · ")}</span>
				</span>
			);
		case "branch":
			return (
				<span className="meta">
					<span>active {formatDay(cs.span.end)}</span>
					<span>{parts.join(" · ")}</span>
				</span>
			);
		case "direct":
			return (
				<span className="meta">
					<span>{formatDay(cs.span.end)}</span>
					<span>{plural(cs.commitCount, "commit")}</span>
					<span>{parts.join(" · ")}</span>
				</span>
			);
	}
}

function Row({
	cs,
	active,
	selected,
	onHover,
	onSelect,
}: {
	cs: ChangeSetSummary;
	active: boolean;
	selected: boolean;
	onHover(id: string | null): void;
	onSelect(id: string): void;
}) {
	return (
		<li>
			<button
				type="button"
				className={`row${active ? " active" : ""}${selected ? " selected" : ""}`}
				aria-pressed={selected}
				onMouseEnter={() => onHover(cs.id)}
				onMouseLeave={() => onHover(null)}
				onFocus={() => onHover(cs.id)}
				onBlur={() => onHover(null)}
				onClick={() => onSelect(cs.id)}
			>
				{cs.kind === "pull_request" && (
					<span className="number">#{cs.number}</span>
				)}
				<span className={cs.kind === "branch" ? "title branch" : "title"}>
					{cs.title}
				</span>
				<Meta cs={cs} />
			</button>
		</li>
	);
}

function Section({
	title,
	items,
	children,
	...row
}: {
	title: string;
	items: ChangeSetSummary[];
	children?: React.ReactNode;
	activeId: string | null;
	selectedId: string | null;
	onHover(id: string | null): void;
	onSelect(id: string): void;
}) {
	if (items.length === 0 && children === undefined) return null;
	return (
		<section>
			<h2>
				{title} <span className="count">{items.length}</span>
			</h2>
			<ul>
				{items.map((cs) => (
					<Row
						key={cs.id}
						cs={cs}
						active={cs.id === row.activeId}
						selected={cs.id === row.selectedId}
						onHover={row.onHover}
						onSelect={row.onSelect}
					/>
				))}
			</ul>
			{children}
		</section>
	);
}

export function ChangeSetList({
	grouped,
	showEmptyBranches,
	onShowEmptyBranches,
	...row
}: {
	grouped: Grouped<ChangeSetSummary>;
	showEmptyBranches: boolean;
	onShowEmptyBranches(show: boolean): void;
	activeId: string | null;
	selectedId: string | null;
	onHover(id: string | null): void;
	onSelect(id: string): void;
}) {
	const toggle =
		grouped.hiddenBranches > 0 || showEmptyBranches ? (
			<button
				type="button"
				className="link"
				onClick={() => onShowEmptyBranches(!showEmptyBranches)}
			>
				{showEmptyBranches
					? "Hide branches with no changes"
					: `Show ${plural(grouped.hiddenBranches, "branch", "branches")} with no changes`}
			</button>
		) : undefined;
	return (
		<>
			<Section title="Pull requests" items={grouped.pullRequests} {...row} />
			<Section title="Branches" items={grouped.branches} {...row}>
				{toggle}
			</Section>
			<Section title="Direct commits" items={grouped.direct} {...row} />
		</>
	);
}

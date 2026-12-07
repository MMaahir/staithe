import type { Layout, Point } from "./layout.ts";
import { FONTS } from "./layout.ts";
import { edgeDimmed, nodeStates, type Touching } from "./selection.ts";

const CORNER = 6;

// An orthogonal route with its corners rounded.
function pathOf(points: readonly Point[]): string {
	const [first, ...rest] = points;
	if (first === undefined) return "";
	let d = `M${first.x},${first.y}`;
	for (let i = 0; i < rest.length; i++) {
		const corner = rest[i] as Point;
		const prev = (i === 0 ? first : rest[i - 1]) as Point;
		const next = rest[i + 1];
		if (next === undefined) {
			d += ` L${corner.x},${corner.y}`;
			break;
		}
		const r = Math.min(
			CORNER,
			Math.hypot(corner.x - prev.x, corner.y - prev.y) / 2,
			Math.hypot(next.x - corner.x, next.y - corner.y) / 2,
		);
		const toward = (from: Point, to: Point) => {
			const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
			return {
				x: from.x + ((to.x - from.x) / len) * r,
				y: from.y + ((to.y - from.y) / len) * r,
			};
		};
		const a = toward(corner, prev);
		const b = toward(corner, next);
		d += ` L${a.x},${a.y} Q${corner.x},${corner.y} ${b.x},${b.y}`;
	}
	return d;
}

export function MapView({
	layout,
	active,
	pickedComponent,
	onPick,
}: {
	layout: Layout;
	active: Touching | null;
	pickedComponent: string | null;
	onPick(componentId: string): void;
}) {
	const states = nodeStates(
		layout.nodes.map((n) => n.id),
		active,
		pickedComponent,
	);
	return (
		<div
			className="map-fit"
			style={{ maxWidth: layout.width, maxHeight: layout.height }}
		>
			<svg
				className="map"
				viewBox={`0 0 ${layout.width} ${layout.height}`}
				role="img"
				aria-label="System map"
			>
				<defs>
					<marker
						id="arrow"
						viewBox="0 0 8 8"
						refX="7"
						refY="4"
						markerWidth="7"
						markerHeight="7"
						orient="auto-start-reverse"
					>
						<path d="M0,0.5 L7.5,4 L0,7.5 z" className="arrowhead" />
					</marker>
				</defs>
				{layout.edges.map((edge) => (
					<g
						key={edge.id}
						className={`edge${edgeDimmed(edge, active) ? " dimmed" : ""}`}
					>
						<path d={pathOf(edge.points)} markerEnd="url(#arrow)" />
						{edge.label !== null && (
							<text
								x={edge.label.x + edge.label.width / 2}
								y={edge.label.y + edge.label.height / 2}
								style={{ font: FONTS.edge }}
								dominantBaseline="central"
								textAnchor="middle"
							>
								{edge.label.text}
							</text>
						)}
					</g>
				))}
				{layout.nodes.map((node) => {
					const state = states.get(node.id);
					const classes = [
						"node",
						state?.lit ? "lit" : "",
						state?.dimmed ? "dimmed" : "",
						state?.picked ? "picked" : "",
					].join(" ");
					const cx = node.x + node.width / 2;
					return (
						// biome-ignore lint/a11y/useSemanticElements: an SVG group cannot be a <button>.
						<g
							key={node.id}
							className={classes}
							role="button"
							tabIndex={0}
							aria-pressed={state?.picked ?? false}
							aria-label={`${node.label}, ${node.layer}`}
							onClick={() => onPick(node.id)}
							onKeyDown={(e) => {
								if (e.key === "Enter" || e.key === " ") {
									e.preventDefault();
									onPick(node.id);
								}
							}}
						>
							<rect
								x={node.x}
								y={node.y}
								width={node.width}
								height={node.height}
								rx={8}
							/>
							<text
								className="node-label"
								x={cx}
								y={node.y + 20}
								style={{ font: FONTS.label }}
								textAnchor="middle"
							>
								{node.label}
							</text>
							<text
								className="node-layer"
								x={cx}
								y={node.y + 37}
								style={{ font: FONTS.layer }}
								textAnchor="middle"
							>
								{node.layer}
							</text>
						</g>
					);
				})}
			</svg>
		</div>
	);
}

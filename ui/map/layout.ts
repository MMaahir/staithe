import ELK, {
	type ElkExtendedEdge,
	type ElkNode,
} from "elkjs/lib/elk.bundled.js";

/** The parts of a system map the layout reads. */
export type MapShape = {
	components: readonly { id: string; label: string; layer: string }[];
	edges: readonly { from: string; to: string; label?: string | undefined }[];
};

export type Point = { x: number; y: number };
export type Box = Point & { width: number; height: number };
export type PlacedNode = Box & { id: string; label: string; layer: string };
export type PlacedEdge = {
	id: string;
	from: string;
	to: string;
	points: Point[];
	label: (Box & { text: string }) | null;
};
export type Layout = {
	width: number;
	height: number;
	nodes: PlacedNode[];
	edges: PlacedEdge[];
};

/** Width of `text` drawn in the CSS `font`. */
export type Measure = (text: string, font: string) => number;

const FAMILY =
	'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
export const FONTS = {
	label: `600 13px ${FAMILY}`,
	layer: `400 11px ${FAMILY}`,
	edge: `400 11px ${FAMILY}`,
};
export const NODE_HEIGHT = 50;
export const NODE_PAD_X = 14;
const EDGE_LABEL_PAD = 4;
const EDGE_LABEL_HEIGHT = 15;

const elk = new ELK();

/**
 * Lays the map out top to bottom with ELK's layered algorithm. Sizes come
 * from the measured text, so ELK leaves room for every component and edge
 * label and routes edges around them. Positions are never stored.
 */
export async function layoutMap(
	map: MapShape,
	measure: Measure,
): Promise<Layout> {
	const byId = new Map(map.components.map((c) => [c.id, c]));
	const graph: ElkNode = {
		id: "root",
		layoutOptions: {
			"elk.algorithm": "layered",
			"elk.direction": "DOWN",
			"elk.edgeRouting": "ORTHOGONAL",
			"elk.edgeLabels.placement": "CENTER",
			"elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
			"elk.layered.spacing.nodeNodeBetweenLayers": "24",
			"elk.layered.spacing.edgeNodeBetweenLayers": "8",
			"elk.layered.spacing.edgeEdgeBetweenLayers": "12",
			"elk.spacing.nodeNode": "28",
			"elk.spacing.edgeNode": "16",
			"elk.spacing.edgeEdge": "12",
			"elk.spacing.edgeLabel": "1",
			"elk.spacing.componentComponent": "40",
			"elk.padding": "[top=16,left=16,bottom=16,right=16]",
		},
		children: map.components.map((c) => ({
			id: c.id,
			width:
				Math.ceil(
					Math.max(
						measure(c.label, FONTS.label),
						measure(c.layer, FONTS.layer),
					),
				) +
				2 * NODE_PAD_X,
			height: NODE_HEIGHT,
		})),
		edges: map.edges.map(
			(e, i): ElkExtendedEdge => ({
				id: `e${i}`,
				sources: [e.from],
				targets: [e.to],
				labels:
					e.label === undefined
						? []
						: [
								{
									text: e.label,
									width:
										Math.ceil(measure(e.label, FONTS.edge)) +
										2 * EDGE_LABEL_PAD,
									height: EDGE_LABEL_HEIGHT,
								},
							],
			}),
		),
	};
	const laid = await elk.layout(graph);
	return {
		width: laid.width ?? 0,
		height: laid.height ?? 0,
		nodes: (laid.children ?? []).map((n) => {
			const c = byId.get(n.id);
			return {
				id: n.id,
				label: c?.label ?? n.id,
				layer: c?.layer ?? "",
				x: n.x ?? 0,
				y: n.y ?? 0,
				width: n.width ?? 0,
				height: n.height ?? 0,
			};
		}),
		edges: (laid.edges ?? []).map((e, i) => {
			const source = map.edges[i];
			const label = e.labels?.[0];
			return {
				id: e.id,
				from: source?.from ?? "",
				to: source?.to ?? "",
				points: (e.sections ?? []).flatMap((s) => [
					s.startPoint,
					...(s.bendPoints ?? []),
					s.endPoint,
				]),
				label:
					label === undefined
						? null
						: {
								text: label.text ?? "",
								x: label.x ?? 0,
								y: label.y ?? 0,
								width: label.width ?? 0,
								height: label.height ?? 0,
							},
			};
		}),
	};
}

// Whether the segment a-b passes through the inside of `box` (Liang-Barsky).
function segmentHitsBox(a: Point, b: Point, box: Box): boolean {
	const inset = 1;
	const [minX, maxX] = [box.x + inset, box.x + box.width - inset];
	const [minY, maxY] = [box.y + inset, box.y + box.height - inset];
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	let t0 = 0;
	let t1 = 1;
	for (const [p, q] of [
		[-dx, a.x - minX],
		[dx, maxX - a.x],
		[-dy, a.y - minY],
		[dy, maxY - a.y],
	] as const) {
		if (p === 0) {
			if (q < 0) return false;
			continue;
		}
		const t = q / p;
		if (p < 0) t0 = Math.max(t0, t);
		else t1 = Math.min(t1, t);
		if (t0 > t1) return false;
	}
	return true;
}

const boxesOverlap = (a: Box, b: Box): boolean =>
	a.x < b.x + b.width &&
	b.x < a.x + a.width &&
	a.y < b.y + b.height &&
	b.y < a.y + a.height;

/**
 * Every place where the drawing would be hard to read: an edge through a
 * component or through another edge's label, an edge label on a component,
 * or two edge labels on each other. Empty for a clean layout.
 */
export function collisions(layout: Layout): string[] {
	const found: string[] = [];
	const crosses = (edge: PlacedEdge, box: Box) =>
		edge.points.some((b, i) => {
			const a = edge.points[i - 1];
			return a !== undefined && segmentHitsBox(a, b, box);
		});
	for (const edge of layout.edges) {
		for (const node of layout.nodes)
			if (crosses(edge, node))
				found.push(`edge ${edge.from}->${edge.to} crosses ${node.id}`);
		for (const other of layout.edges)
			if (other !== edge && other.label !== null && crosses(edge, other.label))
				found.push(
					`edge ${edge.from}->${edge.to} crosses label "${other.label.text}"`,
				);
		if (edge.label === null) continue;
		for (const node of layout.nodes)
			if (boxesOverlap(edge.label, node))
				found.push(`label "${edge.label.text}" covers ${node.id}`);
	}
	const labels = layout.edges.flatMap((e) =>
		e.label === null ? [] : [e.label],
	);
	for (let i = 0; i < labels.length; i++)
		for (let j = i + 1; j < labels.length; j++) {
			const [a, b] = [labels[i], labels[j]];
			if (a !== undefined && b !== undefined && boxesOverlap(a, b))
				found.push(`labels "${a.text}" and "${b.text}" overlap`);
		}
	return found;
}

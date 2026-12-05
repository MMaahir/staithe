import YAML from "yaml";
import { z } from "zod";

export const MAP_FILE = "staithe.map.yaml";

export const ComponentId = z
	.string()
	.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be kebab-case")
	.brand<"ComponentId">();
export type ComponentId = z.infer<typeof ComponentId>;

const Component = z.object({
	id: ComponentId,
	label: z.string().min(1),
	layer: z.string().min(1),
	globs: z.array(z.string().min(1)).min(1),
});

const Edge = z.object({
	from: ComponentId,
	to: ComponentId,
	label: z.string().min(1).optional(),
});

export const SystemMap = z
	.object({
		components: z.array(Component).min(1),
		edges: z.array(Edge),
	})
	.superRefine((map, ctx) => {
		const ids = new Set<string>();
		for (const [i, { id }] of map.components.entries()) {
			if (ids.has(id))
				ctx.addIssue({
					code: "custom",
					path: ["components", i, "id"],
					message: `duplicate component id "${id}"`,
				});
			ids.add(id);
		}
		for (const [i, edge] of map.edges.entries())
			for (const end of ["from", "to"] as const)
				if (!ids.has(edge[end]))
					ctx.addIssue({
						code: "custom",
						path: ["edges", i, end],
						message: `edge names unknown component "${edge[end]}"`,
					});
	});
export type SystemMap = z.infer<typeof SystemMap>;

/** Like `SystemMap.parse`, with an error message a person can read. */
export function toSystemMap(value: unknown): SystemMap {
	const result = SystemMap.safeParse(value);
	if (!result.success)
		throw new Error(`invalid system map\n${z.prettifyError(result.error)}`);
	return result.data;
}

export function parseMap(yaml: string): SystemMap {
	return toSystemMap(YAML.parse(yaml));
}

export function formatMap(map: SystemMap): string {
	return YAML.stringify(map);
}

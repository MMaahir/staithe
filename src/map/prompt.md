Infer a simplified system map of the repository in the current directory, for a dashboard that shows a person which parts of their system coding agents changed over time.

Rules:

- 6 to 14 components. A component is a part a person would name when explaining the system on a whiteboard (a service, a CLI, a subsystem, infrastructure, tests, docs). Not one per folder.
- Every file from `git ls-files` must match the globs of exactly one component. Globs are relative to the repo root and support only `*` (within one path segment), `**` (any number of segments), and `{a,b}`. Every other character is literal.
- `id` is a short kebab-case noun that will stay valid as the code evolves. History is keyed by it, so prefer stable names over clever ones.
- `layer` groups components on the diagram, e.g. app, core, infra, quality, docs.
- Edges point from a component to one it calls, configures, builds, or tests. Give each a 1-3 word label.
- If PREVIOUS_MAP is given below, keep its ids for any component that still exists, and change only what the code now contradicts.

Read only what you need: `git ls-files`, the README, and entry points. Answer with the JSON only.

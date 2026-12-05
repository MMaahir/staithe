import packageJson from "../package.json" with { type: "json" };

const usage = `Usage: staithe [options]

Options:
  --version  Print the version.
  --help     Print this help.
`;

export function main(argv: readonly string[]): number {
	const [first] = argv;
	if (first === "--version") {
		process.stdout.write(`${packageJson.version}\n`);
		return 0;
	}
	if (first === undefined || first === "--help") {
		process.stdout.write(usage);
		return 0;
	}
	process.stderr.write(`Unknown argument: ${first}\n\n${usage}`);
	return 2;
}

if (import.meta.main) {
	process.exitCode = main(process.argv.slice(2));
}

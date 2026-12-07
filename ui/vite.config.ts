import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `pnpm ui:dev` proxies the API to a running `staithe serve`.
const api = process.env.STAITHE_API ?? "http://127.0.0.1:4477";

export default defineConfig({
	root: import.meta.dirname,
	plugins: [react()],
	// elkjs is most of the bundle, about 1.5 MB, and is loaded from localhost.
	build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
	// "/api/", not "/api", which would also send ui/api.ts to the server.
	server: { proxy: { "/api/": api } },
});

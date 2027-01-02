import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

const server = "http://localhost:3000";

export default defineConfig({
  root: "web",
  plugins: [svelte()],
  build: { outDir: "../dist", emptyOutDir: true },
  server: { proxy: { "/api/": server, "/reports/": server, "/mcp": server, "/.well-known/": server } },
});

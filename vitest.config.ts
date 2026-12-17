import { defineConfig } from "vitest/config";
import { resolve } from "path";

export default defineConfig({
	resolve: {
		// Prefer the plugin source over the checked-in main.js bundle.
		extensions: [".ts", ".mjs", ".js", ".mts", ".jsx", ".tsx", ".json"],
		alias: {
			obsidian: resolve(__dirname, "src/__mocks__/obsidian.ts"),
		},
	},
	test: {
		include: ["src/**/*.test.ts"],
		environment: "node",
	},
});

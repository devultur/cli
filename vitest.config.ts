import { defineConfig } from "vitest/config";

export default defineConfig({
	// Several tests run real processes, and a busy machine takes longer than Vitest's five seconds.
	test: { testTimeout: 20_000 },
});

// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [react()],
	test: {
		// The site's code runs in Node at build time, and the tests render it
		// there too, so no browser environment is needed.
		environment: "node",
		include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"],
		// A busy machine can push a render past five seconds and fail the
		// commit hook for nothing. A real hang still fails.
		testTimeout: 20_000,
	},
});

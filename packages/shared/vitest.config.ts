// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// Node has no DOM, like React Native, so a test that needs one fails.
		environment: "node",
		// Tests change language and read the words right after.
		setupFiles: ["./src/i18n/every-language.ts"],
		include: ["src/**/*.test.ts"],
		globals: false,
	},
});

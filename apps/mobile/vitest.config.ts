// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The tests cover the screens' logic, which imports no React Native, and the
// build scripts. How a feed scrolls also depends on React Native's list, so
// that one is there to import, with its Flow types taken out.

import { createRequire } from "node:module";
import { dirname, sep } from "node:path";

import { defineConfig } from "vitest/config";

const from = createRequire(import.meta.url);
const babel = from("@babel/core") as {
	transformAsync: (code: string, options: object) => Promise<{ code: string; map: null }>;
};
const fromReactNative = createRequire(from.resolve("react-native/package.json"));
const LISTS = "@react-native/virtualized-lists";
const lists = dirname(fromReactNative.resolve(`${LISTS}/package.json`));

export default defineConfig({
	define: { __DEV__: "false" },
	resolve: { alias: { [LISTS]: lists } },
	plugins: [
		{
			name: "react-native-lists",
			enforce: "pre",
			transform: (code, id) =>
				id.startsWith(lists + sep)
					? babel.transformAsync(code, {
							filename: id,
							babelrc: false,
							configFile: false,
							presets: [
								["babel-preset-expo", { disableImportExportTransform: true }],
							],
							caller: { name: "metro", platform: "ios" },
						})
					: null,
		},
	],
	test: {
		environment: "node",
		include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
		server: { deps: { inline: [LISTS] } },
	},
});

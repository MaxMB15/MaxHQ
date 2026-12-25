// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The app as it ships, on a heavy day of sample data, for
// scripts/bench/desktop-ui.mjs to measure. Set `BENCH_PROFILE` for a build that
// keeps component names and React's profiler, which counts what renders but
// runs slower.

import path from "node:path";
import { defineConfig, mergeConfig } from "vite";

import app from "./vite.config";

const profile = Boolean(process.env.BENCH_PROFILE);

export default mergeConfig(
	app,
	defineConfig({
		resolve: {
			alias: [
				{
					find: /^@\/data$/,
					replacement: path.resolve(import.meta.dirname, "src/dev/heavy-day.ts"),
				},
				...(profile
					? [{ find: /^react-dom\/client$/, replacement: "react-dom/profiling" }]
					: []),
			],
		},
		build: { minify: !profile, reportCompressedSize: false },
	})
);

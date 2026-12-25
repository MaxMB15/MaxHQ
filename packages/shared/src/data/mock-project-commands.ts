// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { FoundCommand } from "../bindings";

/** What the files in every sample folder offer. */
export const MOCK_FOUND: FoundCommand[] = [
	{
		command: { name: "Dev", command: "pnpm dev", keeps_running: true },
		from: "package.json",
		runs: "vite --port 5173",
		more: false,
	},
	{
		command: { name: "Test", command: "pnpm test" },
		from: "package.json",
		runs: "vitest run",
		more: false,
	},
	{
		command: { name: "Build", command: "pnpm build" },
		from: "package.json",
		runs: "tsc --noEmit\nvite build",
		more: false,
	},
	{
		command: { name: "Cargo test", command: "cargo test" },
		from: "Cargo.toml",
		runs: null,
		more: false,
	},
	{
		command: { name: "Lint", command: "make lint" },
		from: "Makefile",
		runs: "ruff check .",
		more: true,
	},
];

// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { timelineItem } from "./build";
import { stepFailed, triesOf } from "./tries";

const ran = (command: string, exit_code: number | null = 0) =>
	timelineItem(
		{
			kind: "command",
			command,
			cwd: null,
			exit_code,
			output: "",
			output_truncated: false,
			background: false,
		},
		{ id: "c" }
	);

describe("a step that failed", () => {
	it("says so by its status or by how the command exited", () => {
		expect(stepFailed(ran("ls"))).toBe(false);
		expect(stepFailed(ran("ls", null))).toBe(false);
		expect(stepFailed(ran("ls", 2))).toBe(true);
		expect(stepFailed({ ...ran("ls", null), status: "failed" })).toBe(true);
	});
});

describe("what a command tried", () => {
	it.each([
		["cargo test -p daemon", ["cargo test"]],
		["cargo +1.100.0 clippy --all", ["cargo clippy"]],
		["cd app && RUST_LOG=info /usr/bin/cargo test 2>&1 | tail -20", ["cargo test"]],
		["git -C ../other commit -m 'a && b; c'", ["git commit"]],
		["pnpm lint && pnpm test", ["pnpm lint", "pnpm test"]],
		["sudo env A=1 systemctl restart nginx", ["systemctl restart"]],
		["python3 migrate.py", ["python3 migrate.py"]],
		["make", ["make"]],
	])("%s", (command, tried) => {
		expect(triesOf(ran(command))).toEqual(tried);
	});

	it.each(["ls missing", "grep -rn 'a|b' src | head", "cd x; cat a.txt || echo none", ""])(
		"is nothing for one that only looks: %s",
		(command) => {
			expect(triesOf(ran(command))).toEqual([]);
		}
	);

	it("isn't only a look when something else runs too", () => {
		expect(triesOf(ran("grep -q x f && cargo test"))).toEqual(["cargo test"]);
	});
});

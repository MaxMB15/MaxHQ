// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { PullComment } from "../bindings";

import { threadsOf } from "./threads";

const comment = (id: number, thread?: PullComment["thread"]): PullComment => ({
	id,
	author: "sam",
	body: "Why?",
	at: id,
	path: null,
	line: null,
	url: "https://github.com/owner/repo/pull/7",
	...(thread ? { thread } : {}),
});

describe("threadsOf", () => {
	it("puts replies under what they answer, by when each thread began", () => {
		const thread = { id: "t1", resolved: false };
		const threads = threadsOf([
			comment(1, thread),
			comment(2),
			comment(3, { id: "t2", resolved: null }),
			comment(4, thread),
		]);
		expect(threads.map(({ id, resolved }) => [id, resolved])).toEqual([
			["t1", false],
			[null, null],
			["t2", null],
		]);
		expect(threads.map(({ comments }) => comments.map((one) => one.id))).toEqual([
			[1, 4],
			[2],
			[3],
		]);
	});
});

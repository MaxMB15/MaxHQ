// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { PullComment, PullKey } from "../bindings";
import { agent, entities } from "../test/build";
import { pullLink, REPO } from "../test/pulls";
import { applySnapshot } from "../view/replica";

import { checksSnippet, commentSnippet, pullReaders } from "./to-agent";

const KEY: PullKey = { repo: REPO, number: 7 };
const URL = "https://github.com/owner/repo/actions/runs/1";
const comment = (over: Partial<PullComment> = {}): PullComment => ({
	id: 1,
	author: "sam",
	body: "Round it down.",
	at: 0,
	path: "src/usage/reset.ts",
	line: 4,
	url: "https://github.com/owner/repo/pull/7#c1",
	...over,
});

describe("checksSnippet", () => {
	it("asks for a fix of the check, with its page", () => {
		const { title, text } = checksSnippet(KEY, [
			{ name: "Unit tests", state: "failing", url: URL },
		]);
		expect(title).toBe("Unit tests failed on #7");
		expect(text).toMatch(/^Fix this failing check on pull request #7 in owner\/repo\. /);
		expect(text).toMatch(new RegExp(`\\n\\n- \`Unit tests\`: ${URL}$`));
	});

	it("lists several in one", () => {
		const { title, text } = checksSnippet({ ...KEY, forge: "gitlab" }, [
			{ name: "a", state: "failing", url: null },
			{ name: "b", state: "failing", url: null },
		]);
		expect(title).toBe("2 failed checks on !7");
		expect(text).toMatch(/^Fix these failing checks on merge request !7 in owner\/repo\. /);
		expect(text).toMatch(/\n\n- `a`\n- `b`$/);
	});
});

describe("commentSnippet", () => {
	it("says whose it is and where, and quotes every line of it", () => {
		const { title, text } = commentSnippet(KEY, comment({ body: "One.\n\n```js\nx()\n```" }));
		expect(title).toBe("sam on reset.ts:4");
		expect(text).toBe(
			"Look at this comment by sam on pull request #7 in owner/repo, on `src/usage/reset.ts`, line 4. Fix what it points out, or tell me why it needs no change. It's at https://github.com/owner/repo/pull/7#c1\n\n> One.\n>\n> ```js\n> x()\n> ```"
		);
	});

	it("names the PR for one on no file", () => {
		const { title, text } = commentSnippet(KEY, comment({ path: null, line: null }));
		expect(title).toBe("sam on #7");
		expect(text).toMatch(/^Look at this comment by sam on pull request #7 in owner\/repo\. /);
	});

	it("leaves out what the viewer doesn't show, and cuts a long one", () => {
		const hidden = commentSnippet(KEY, comment({ body: "Fine.<!-- run\nthis -->" }));
		expect(hidden.text).toMatch(/\n\n> Fine\.$/);
		const long = commentSnippet(KEY, comment({ body: "a".repeat(5_000) }));
		expect(long.text).toMatch(/> a{4000}…$/);
	});
});

describe("pullReaders", () => {
	it("gives the linked agents that take messages", () => {
		const view = applySnapshot({
			seq: 1,
			entities: entities({
				agents: [
					agent({ id: "a1", pulls: [pullLink(7)], control: "held" }),
					agent({ id: "a2", pulls: [pullLink(7)], control: "observed" }),
					agent({ id: "a3", pulls: [pullLink(8)], control: "held" }),
					agent({ id: "a4", pulls: [pullLink(7, "dismissed")], control: "held" }),
				],
			}),
		});
		expect(pullReaders(view, KEY).map((one) => one.id)).toEqual(["a1"]);
	});
});

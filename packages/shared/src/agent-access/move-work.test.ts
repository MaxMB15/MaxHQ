// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import type { MoveWork, WorkStays, WorkWarning } from "../bindings";
import { i18n } from "../i18n";

import { workGoes, workLines } from "./move-work";

const work = (over: Partial<MoveWork> = {}): MoveWork => ({
	commits: 3,
	files: 5,
	ignored: 4,
	ignored_names: [".env", "node_modules/", "dist/"],
	bytes: 1_400_000,
	lands: { path: "/trees/app/fix", branch: "fix" },
	...over,
});

const lines = (over: Partial<MoveWork> = {}) => workLines(work(over), "Mac", "devbox");

afterEach(() => {
	void i18n.changeLanguage("en");
});

describe("what a move does with the work", () => {
	it("names what goes, where it lands and what stays", () => {
		expect(workGoes(work())).toBe(true);
		expect(lines().lines).toEqual([
			"Goes along: 3 unpushed commits and 5 changed files, about 1.4 MB, straight from Mac to devbox.",
			"Lands in a worktree of its own on devbox: /trees/app/fix, on branch fix.",
			"Nothing in its folder on Mac changes, and nothing is pushed.",
			"4 files and folders that git ignores stay on Mac: .env, node_modules/, dist/, …",
		]);
		expect(lines({ commits: 0, files: 1 }).lines[0]).toContain("Goes along: 1 changed file,");
		expect(lines({ files: 0, bytes: 2_300_000_000 }).lines[0]).toContain(
			"Goes along: 3 unpushed commits, about 2.3 GB,"
		);
		expect(lines({ ignored: 1, ignored_names: [".env"] }).lines[3]).toBe(
			"1 file or folder that git ignores stays on Mac: .env"
		);
	});

	it("says why the branch is another one, and which keys go along", () => {
		const lands = { path: "/trees/app/main-2", branch: "main-2" };
		const why = (renamed: NonNullable<MoveWork["lands"]>["renamed"]) =>
			lines({ lands: { ...lands, renamed } }).lines[1];
		expect(why("checked_out")).toContain("is checked out on devbox already");
		expect(why("own_commits")).toContain("has other commits on devbox");
		expect(why("detached")).toContain("the agent is on none now");
		expect(why("other")).toContain("devbox can't have one by the name");
		const env = Array.from({ length: 7 }, (_, n) => `.env.${n}`);
		expect(lines({ env_files: env }).lines[3]).toBe(
			"Files git ignores that go along, as the project's setting says: .env.0, .env.1, .env.2, .env.3, .env.4 and 2 more. They can hold keys."
		);
	});

	it("says why work stays, in a sentence that ends once", () => {
		const reasons: [WorkStays, string][] = [
			[{ why: "older_from" }, "maxd on Mac is older and can't send it."],
			[{ why: "older_to" }, "maxd on devbox is older and can't take it."],
			[{ why: "container" }, "An older maxd can't take work into or out of a container."],
			[{ why: "unreachable" }, "Its container doesn't answer."],
			[{ why: "no_repo" }, "Its folder isn't in a git repository."],
			[{ why: "no_commits" }, "Its repository has no commit yet."],
			[{ why: "unfinished" }, "A merge, rebase or the like isn't finished there."],
			[{ why: "no_checkout" }, "The folder on devbox isn't a checkout"],
			[{ why: "no_shared" }, "shares no commit with this one."],
			[{ why: "too_big", limit_mb: 1000 }, "It's more than the 1 GB devbox takes."],
			[
				{ why: "no_room", needs: 4_000_000_000, free: 1_500_000_000 },
				"It takes 4 GB of disk there with the checkout, and devbox has room for 1.5 GB.",
			],
			[
				{ why: "twin_names", first: "A.md", second: "a.md" },
				"devbox can't tell A.md and a.md apart.",
			],
			[{ why: "odd_name", path: "a:b" }, "devbox can't have a file named a:b."],
			[{ why: "failed", reason: "git says: no" }, "git says: no."],
			[{ why: "other" }, "It can't go along."],
		];
		for (const [stays, words] of reasons) {
			const said = lines({ stays, lands: undefined, ignored: 0 });
			expect(said.lines).toHaveLength(1);
			expect(said.lines[0]).toContain(
				"Stays on Mac: 3 unpushed commits and 5 changed files."
			);
			expect(said.lines[0]).toContain(words);
			expect(said.lines[0]).toMatch(/[^.]\.$/);
		}
		const unread = { commits: 0, files: 0, ignored: 0, lands: undefined };
		expect(lines({ ...unread, stays: { why: "no_repo" } }).lines).toEqual([
			"The work in its folder stays on Mac. Its folder isn't in a git repository.",
		]);
	});

	it("says there's nothing to take along when all of it is pushed", () => {
		const nothing = [
			"Everything in its folder is committed and pushed, so there's no work to take along.",
		];
		expect(workLines(null, "Mac", "devbox").lines).toEqual(nothing);
		const none = { commits: 0, files: 0, ignored: 0, bytes: 0 };
		expect(workLines(none, "Mac", "devbox").lines).toEqual(nothing);
	});

	it("warns only about work that goes, and names what it's about", () => {
		const warnings: WorkWarning[] = [
			{ about: "shared_folder", agents: 1 },
			{ about: "inner_repos", count: 2, names: ["vendor/a", "vendor/b"] },
			{ about: "outside_links", count: 5, names: ["a", "b", "c"] },
			{ about: "overlooked", count: 1, names: ["local.json"] },
			{ about: "no_new_files" },
		];
		const programs = [
			{ there: false, settings: ["filter.x.clean = x"], token: "a" },
			{ there: true, settings: ["filter.y.smudge = y"], token: "b" },
		];
		expect(lines({ warnings, programs }).warnings).toEqual([
			"1 other agent works in the same folder, so what it changed goes along too.",
			"2 repositories inside it, such as submodules, are empty there, and the work in them stays on Mac: vendor/a, vendor/b",
			"5 changed links lead out of the folder and may lead nowhere there: a, b, c, …",
			"1 changed file stays on Mac, since git was told to overlook it: local.json",
			"Git was told not to look for new files in that repository, so any there are stay on Mac.",
			"Git on Mac runs programs from the repository's own settings to read the files, outside any sandbox: filter.x.clean = x. An agent can write those settings.",
			"Git on devbox runs programs from the repository's own settings to write the files, outside any sandbox: filter.y.smudge = y. An agent can write those settings.",
		]);
		expect(lines({ warnings, programs, stays: { why: "other" } }).warnings).toEqual([]);
	});

	it("says what comes out of a container, and which keys there stay apart from it", () => {
		const out = lines({
			warnings: [{ about: "leaves_container" }],
			env_there: [".env", ".env.local"],
			ignored: 0,
		});
		expect(out.warnings).toEqual([
			"An agent in a container made these files, and outside it nothing holds back what runs them. Until you trust them there, the new agent starts without the hooks, MCP servers and settings in them.",
		]);
		expect(out.lines.at(-1)).toBe(
			"The project's own ignored files on devbox aren't copied in beside it, since they can hold keys: .env, .env.local"
		);
		const stays = lines({ env_there: [".env"], stays: { why: "unreachable" } });
		expect(stays.lines.join(" ")).not.toContain("beside it");
	});

	it("says it in each language", () => {
		for (const language of ["nl", "de", "fr", "es"]) {
			void i18n.changeLanguage(language);
			const said = lines({ warnings: [{ about: "no_new_files" }] });
			const text = [...said.lines, ...said.warnings].join(" ");
			expect(text).toContain("/trees/app/fix");
			expect(text).not.toMatch(/Goes along|worktree of its own|{{/);
		}
	});
});

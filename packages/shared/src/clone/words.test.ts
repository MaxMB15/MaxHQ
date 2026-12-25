// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { CloneProblem } from "../bindings";

import { type ClonePlace, cloneWording } from "./words";

const place = (repo: string | null = null): ClonePlace => ({
	device: "devbox",
	repo,
	gitlabs: ["git.example.com"],
});

describe("the clone banner", () => {
	it("names the stage and how far it got while git clones", () => {
		const cloning = cloneWording(
			{ state: "cloning", stage: "receiving", percent: 42, stalled: false },
			place()
		);
		expect(cloning.title).toBe("Cloning: receiving objects, 42%");
		expect(cloning.body).toBe("Agents can start in this folder once git is done.");
	});

	it("says a clone stalled, with how far it got when git said", () => {
		const at = (percent: number | null) =>
			cloneWording({ state: "cloning", stage: "receiving", percent, stalled: true }, place())
				.title;
		expect(at(17)).toBe("Clone stalled at 17%");
		expect(at(null)).toBe("Clone stalled");
	});

	it("says why a clone failed, as a sentence, with what Retry and Remove do", () => {
		const reason = "destination path already exists.";
		expect(cloneWording({ state: "failed", reason }, place())).toEqual({
			title: "Clone failed",
			body: "Destination path already exists. Retry runs it again, and Remove forgets the folder.",
		});
		expect(cloneWording({ state: "canceled" }, place()).title).toBe("Clone stopped");
	});

	it("says what to do about what it knows, beside git's own words", () => {
		const failed = (why: CloneProblem) =>
			cloneWording({ state: "failed", reason: "fatal: git said so", why }, place());
		expect(failed("network").body).toMatch(/^devbox couldn't reach the server/);
		expect(failed("space").body).toMatch(/^The disk on devbox is full/);
		expect(failed("not_found").body).toMatch(/^The server has no such repository/);
		expect(failed("host_key").body).toMatch(/^SSH on devbox doesn't trust that server/);
		expect(failed("network").said).toBe("fatal: git said so");
		expect(failed("unknown").body).toMatch(/^fatal: git said so\. Retry/);
	});

	it.each([
		["https://github.com/owner/name.git", "gh auth login"],
		["https://gitlab.com/group/app.git", "glab auth login --hostname gitlab.com"],
		["https://git.example.com/group/app", "glab auth login --hostname git.example.com"],
		["https://code.example.org/app", "git ls-remote https://code.example.org/app"],
		["git@github.com:owner/name.git", "ssh -T git@github.com"],
		["/srv/name.git", undefined],
	])("signs in to the server of %s with its own tool", (repo, command) => {
		const words = cloneWording(
			{ state: "failed", reason: "fatal: no", why: "sign_in" },
			place(repo)
		);
		expect(words.command).toBe(command);
	});
});

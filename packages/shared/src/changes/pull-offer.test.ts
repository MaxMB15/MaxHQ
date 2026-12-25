// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Changes, Entity, PullLink } from "../bindings";
import { forgeTerms } from "../forge/terms";
import { agent, device, entities, link, NOW, project, workspace } from "../test/build";
import { githubUser, gitlabUser } from "../test/pulls";
import { applySnapshot } from "../view/replica";
import { openedText, pullOffer, signInBlock, startingText } from "./pull-offer";

type Branch = Parameters<typeof pullOffer>[0];
const branch = (over: Partial<Changes> = {}): Branch => ({
	branch: "fix/login",
	head: "h1",
	base: null,
	upstream: "origin/fix/login",
	ahead: 0,
	behind: 0,
	unpushed: 0,
	bases: ["origin/main", "origin/dev"],
	...over,
});
const linked = (head: string, state: "open" | "merged", source = "you") =>
	agent({
		id: "a1",
		pulls: [
			{ key: { repo: "owner/repo", number: 7 }, source, snapshot: { head, state } },
		] as unknown as PullLink[],
	});

describe("pullOffer", () => {
	it("offers the branch into the one it left, named as the forge does", () => {
		expect(pullOffer(branch(), undefined)).toEqual({
			kind: "offer",
			head: "fix/login",
			bases: ["main", "dev"],
			base: "main",
			pushes: false,
		});
		expect(pullOffer(branch({ base: "origin/dev" }), undefined)).toMatchObject({ base: "dev" });
	});

	it("pushes first when commits wait, with or without a branch on the remote", () => {
		expect(pullOffer(branch({ ahead: 1 }), undefined)).toMatchObject({ pushes: true });
		expect(
			pullOffer(branch({ upstream: "origin/main", unpushed: 2 }), undefined)
		).toMatchObject({ head: "fix/login", pushes: true });
	});

	it("has none for a branch with nothing of its own, and for one others start from", () => {
		const none = (over: Partial<Changes>) => pullOffer(branch(over), undefined).kind;
		expect(none({ upstream: null })).toBe("none");
		expect(none({ branch: "dev", upstream: "origin/dev", ahead: 1 })).toBe("none");
		expect(none({ branch: null })).toBe("none");
		expect(none({ head: null })).toBe("none");
		expect(none({ bases: [] })).toBe("none");
	});

	it("shows the one that's open for this branch instead", () => {
		expect(pullOffer(branch(), linked("fix/login", "open"))).toMatchObject({
			kind: "open",
			link: { key: { number: 7 } },
		});
		expect(pullOffer(branch(), linked("fix/login", "merged")).kind).toBe("offer");
		expect(pullOffer(branch(), linked("other", "open")).kind).toBe("offer");
		expect(pullOffer(branch(), linked("fix/login", "open", "dismissed")).kind).toBe("offer");
	});
});

describe("startingText", () => {
	const made = (messages: string[], over = {}) => ({
		branch: "fix/login",
		messages,
		whole: true,
		...over,
	});
	const named = { title: "Fix login page", body: "" };

	it("takes the only commit's message", () => {
		const text = made(["Fix the login\n\nIt asked twice.\n\nCloses #4"]);
		expect(startingText("fix/login", text, 1)).toEqual({
			title: "Fix the login",
			body: "It asked twice.\n\nCloses #4",
		});
		expect(startingText("fix/login", made(["x".repeat(300)]), 0).title).toHaveLength(255);
	});

	it("takes the branch's name otherwise", () => {
		const name = "fix/login-page";
		expect(startingText(name, null, 1)).toEqual(named);
		for (const other of [
			made(["One", "Two"], { branch: name }),
			made(["One"], { branch: name, whole: false }),
			made(["One"]),
		])
			expect(startingText(name, other, 1)).toEqual(named);
		// The agent committed on top.
		expect(startingText(name, made(["One"], { branch: name }), 2)).toEqual(named);
	});
});

describe("openedText", () => {
	const opened = (over = {}) => ({
		pull: { repo: "owner/repo", number: 7 },
		url: "https://github.com/owner/repo/pull/7",
		existing: false,
		link_problem: null,
		...over,
	});

	it("says it's open, however it came to be", () => {
		expect(openedText(opened(), forgeTerms("github"))).toBe("Opened PR #7.");
		expect(openedText(opened({ existing: true }), forgeTerms("gitlab"))).toBe(
			"MR !7 was open already."
		);
		expect(
			openedText(opened({ link_problem: "The agent is gone." }), forgeTerms("github"))
		).toBe("Opened PR #7. It isn't linked to this agent: The agent is gone.");
	});
});

describe("signInBlock", () => {
	const OFFLINE = { state: "unreachable", reason: "gone", last_seen: null } as const;
	const viewOf = (repo: string | null, extra: Entity[] = []) =>
		applySnapshot({
			seq: 1,
			entities: [
				...entities({
					projects: [{ ...project("p", "P"), repo }],
					devices: [
						device({ id: "dev-mac", name: "Mac" }),
						device({ id: "dev-old", name: "old" }),
					],
					links: [
						link({ id: "mac", name: "Mac" }),
						link({ id: "old", name: "old", state: OFFLINE }),
					],
					workspaces: [workspace({ id: "w", project: "p", device: "dev-mac" })],
					agents: [agent({ id: "a1", workspace: "w" })],
				}),
				...extra,
			],
		});
	const block = (repo: string | null, ...extra: Entity[]) =>
		signInBlock(viewOf(repo, extra), NOW, "a1");

	it("asks for the forge's sign-in, before a push", () => {
		expect(block("owner/repo")).toEqual({
			why: "Sign in to GitHub in Settings to open pull requests here.",
			signIn: "github",
		});
		expect(block("https://gitlab.com/group/app.git")).toEqual({
			why: "Sign in to gitlab.com in Settings to open merge requests here.",
			signIn: "gitlab",
		});
		const reads = gitlabUser("dev-mac", "gitlab.com", { read_only: true });
		expect(block("https://gitlab.com/group/app.git", reads)).toMatchObject({
			signIn: "gitlab",
		});
	});

	it("says when the device that holds it is too old", () => {
		const old = viewOf("owner/repo", [
			githubUser("dev-mac"),
			{ entity: "device_link", ...link({ id: "mac", name: "Mac", protocol: 94 }) },
		]);
		expect(signInBlock(old, NOW, "a1")).toEqual({
			why: "The device that holds your sign-in needs a newer maxd to open one.",
			signIn: null,
		});
	});

	it("waits for the device that holds it, and is clear once it's there", () => {
		expect(block("owner/repo", githubUser("dev-old"))).toEqual({
			why: "Opening one needs old, which is offline.",
			signIn: null,
		});
		expect(block("owner/repo", githubUser("dev-mac"))).toBeNull();
		expect(block(null)).toBeNull();
	});
});

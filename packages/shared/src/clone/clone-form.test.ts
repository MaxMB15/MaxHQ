// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { CLONE_URL_SINCE, type Entity, type Project, type Workspace } from "../bindings";
import { emptyChoices, planStart } from "../new-agent/spec";
import { account, device, entities, link, NOW, project, workspace } from "../test/build";
import { applySnapshot, type ViewState } from "../view/replica";

import { readAddress } from "./address";
import {
	canClone,
	checkoutOf,
	checkoutParent,
	type CloneChoices,
	cloneDevice,
	cloneDevices,
	fillClone,
	NO_CLONE,
	planClone,
	repoSuggestions,
} from "./clone-form";

const at = (id: string, path: string, over: Partial<Workspace> = {}): Workspace =>
	workspace({
		id: `w-${id}`,
		project: `p-${id}`,
		device: "dev-mac",
		location: { type: "folder", path },
		...over,
	});
const of = (id: string, repo: string | null): Project => ({ ...project(`p-${id}`, id), repo });

const viewOf = ({
	workspaces = [],
	projects = [],
	protocol = CLONE_URL_SINCE,
	extra = [],
}: {
	workspaces?: Workspace[];
	projects?: Project[];
	protocol?: number;
	extra?: Entity[];
}): ViewState =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				devices: [device({ id: "dev-mac" }), device({ id: "dev-box", name: "devbox" })],
				links: [
					link({ id: "mac", device: "dev-mac", route: { type: "local" }, protocol }),
					link({ id: "box", name: "devbox", device: "dev-box", protocol: 1 }),
				],
				accounts: [account({ id: "a", device: "dev-mac" })],
				projects,
				workspaces,
			}),
			...extra,
		],
	});

const PROJECTS = [
	of("comet", "git@github.com:Owner/Comet.git"),
	of("orbit", "https://github.com/owner/orbit"),
	of("lab", "https://git.example.com/group/lab.git"),
	of("scratch", null),
];
const PLACES = [
	at("comet", "/Users/you/code/comet"),
	at("orbit", "/Users/you/code/orbit"),
	at("lab", "/Users/you/work/lab"),
	at("scratch", "/Users/you/a"),
];

const read = (typed: string) => {
	const found = readAddress(typed);
	if (!found.ok) throw Error(found.reason);
	return found.address;
};

describe("the device to clone on", () => {
	it("is this Mac until you pick another, and never one that can't", () => {
		const view = viewOf({});
		expect(cloneDevice(view, null)).toBe("dev-mac");
		expect(cloneDevice(view, "dev-box")).toBe("dev-mac");
		expect(cloneDevices(view).find((o) => o.value === "dev-box")).toMatchObject({
			disabled: true,
			detail: "Update its maxd first",
		});
	});

	it("is none while every maxd is from before", () => {
		const view = viewOf({ protocol: CLONE_URL_SINCE - 1 });
		expect(canClone(view)).toBe(false);
		expect(planClone(view, fillClone(view, { ...NO_CLONE, typed: "owner/name" }))).toEqual({
			ok: false,
			reason: "No connected device can clone yet.",
		});
	});
});

describe("the folder a checkout goes in", () => {
	it("is where most of your projects with a remote are", () => {
		const view = viewOf({ projects: PROJECTS, workspaces: PLACES });
		expect(checkoutParent(view, "dev-mac")).toBe("/Users/you/code");
	});

	it("is ~/code with no projects, and leaves out a clone that isn't done", () => {
		const clone = { state: { state: "canceled" as const } };
		const view = viewOf({
			projects: PROJECTS,
			workspaces: [at("comet", "/Users/you/tmp/comet", { clone })],
		});
		expect(checkoutParent(view, "dev-mac")).toBe("~/code");
	});
});

describe("a checkout the device has already", () => {
	it("is found however the address is written", () => {
		const view = viewOf({ projects: PROJECTS, workspaces: PLACES });
		const page = read("https://github.com/owner/comet/pull/3");
		expect(checkoutOf(view, "dev-mac", page)?.id).toBe("w-comet");
		expect(checkoutOf(view, "dev-box", page)).toBeUndefined();
	});
});

describe("the repositories the field suggests", () => {
	it("are the ones your GitHub App reaches and your projects elsewhere, once each", () => {
		const app: Entity = {
			entity: "credential",
			id: "cred-app",
			device: "dev-box",
			stored_at: NOW,
			problem: null,
			kind: {
				type: "github_app",
				app_id: 1,
				slug: null,
				key_sha256: "",
				repos: ["owner/comet", "owner/new", "owner/Orbit"],
			},
		};
		const view = viewOf({ projects: PROJECTS, workspaces: PLACES.slice(0, 1), extra: [app] });
		expect(repoSuggestions(view, "dev-mac").map((s) => s.name)).toEqual([
			"https://git.example.com/group/lab.git",
			"owner/new",
			"owner/orbit",
		]);
	});
});

describe("the clone to send", () => {
	const view = viewOf({ projects: PROJECTS, workspaces: PLACES });
	const plan = (over: Partial<CloneChoices>) =>
		planClone(view, fillClone(view, { ...NO_CLONE, typed: "owner/name", ...over }));

	it("fills in what you left open", () => {
		expect(plan({})).toEqual({
			ok: true,
			device: "dev-mac",
			url: "https://github.com/owner/name.git",
			parent: "/Users/you/code",
			name: "name",
		});
	});

	it("needs an address, a full path and a name", () => {
		const why = (over: Partial<CloneChoices>) => {
			const made = plan(over);
			return made.ok ? null : made.reason;
		};
		expect(why({ typed: "ext::sh" })).toBe(
			"Give an https or ssh address, or owner/name on GitHub."
		);
		expect(why({ parent: "code" })).toBe("Give the folder it goes in as a full path.");
		expect(why({ parent: "~/code" })).toBeNull();
		expect(why({ name: "a/b" })).toBe("A folder's name can't have a slash.");
		expect(why({ name: "" })).toBe("Name the new folder.");
		expect(why({ typed: "owner/comet" })).toBe(
			"/Users/you/code/comet is already a workspace on mac."
		);
	});
});

describe("an agent in a folder that's being cloned", () => {
	it("waits until the clone is done", () => {
		const plan = (state: NonNullable<Workspace["clone"]>["state"]) => {
			const view = viewOf({
				projects: PROJECTS,
				workspaces: [at("comet", "/Users/you/code/comet", { clone: { state } })],
			});
			const made = planStart(view, emptyChoices("p-comet"));
			return made.ok ? null : made.reason;
		};
		expect(plan({ state: "cloning", stage: "receiving", percent: 4, stalled: false })).toBe(
			"An agent can start once the clone is done"
		);
		expect(plan({ state: "failed", reason: "fatal: no" })).toBe(
			"The clone has to finish first"
		);
	});
});

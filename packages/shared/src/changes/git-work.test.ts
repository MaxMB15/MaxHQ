// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Changes, NewPull } from "../bindings";
import { mockSource } from "../data/mock-source";
import { applySnapshot, type ViewState } from "../view/replica";
import { connectView, createViewStore } from "../view/store";
import type { ExitedStatus } from "../terminal/ended";
import { watchRunEnd } from "../terminal/run-end";
import { agent, device, entities, link, workspace } from "../test/build";
import { BRANCH_MOVED } from "./git-commands";
import { baseName, gitRunner, pushPlan, pushTarget } from "./git-state";
import {
	createGitWork,
	draftOf,
	type GitStep,
	type GitWorkHost,
	leftOf,
	runText,
} from "./git-work";

type Branch = Parameters<typeof pushPlan>[0];
const branch = (over: Partial<Changes> = {}): Branch => ({
	branch: "fix/login",
	head: "h1",
	upstream: "origin/fix/login",
	ahead: 0,
	behind: 0,
	unpushed: 0,
	bases: ["origin/main", "origin/dev"],
	...over,
});

describe("pushTarget", () => {
	it("goes where the branch's own name is followed, whatever the remote's called", () => {
		expect(pushTarget(branch({ upstream: "team/fork/fix/login" }))).toEqual({
			remote: "team/fork",
			branch: "fix/login",
			to: "fix/login",
			follow: false,
		});
	});

	it("sets up its own name on origin when it follows nothing", () => {
		expect(pushTarget(branch({ upstream: null }))).toEqual({
			remote: "origin",
			branch: "fix/login",
			to: "fix/login",
			follow: true,
		});
		expect(pushTarget(branch({ upstream: "main" }))).toMatchObject({
			remote: "origin",
			follow: true,
		});
	});

	it("never goes to the branch it was made from", () => {
		expect(pushTarget(branch({ upstream: "origin/main" }))).toMatchObject({
			to: "fix/login",
			follow: true,
		});
		expect(pushTarget(branch({ upstream: "fork/dev" }))).toMatchObject({
			remote: "fork",
			to: "fix/login",
			follow: true,
		});
	});

	it("keeps another name it was told to follow", () => {
		expect(pushTarget(branch({ upstream: "origin/dev-2/login" }))).toMatchObject({
			to: "dev-2/login",
			follow: false,
		});
		expect(pushTarget(branch({ branch: null }))).toBeNull();
	});
});

describe("pushPlan", () => {
	it("counts the commits its remote branch doesn't have", () => {
		expect(pushPlan(branch({ ahead: 2 }))).toMatchObject({
			kind: "ready",
			commits: 2,
			asks: false,
		});
		expect(pushPlan(branch({ upstream: null, unpushed: 3 }))).toMatchObject({ commits: 3 });
		// What it's ahead of the branch it was made from may be pushed already.
		expect(pushPlan(branch({ upstream: "origin/main", ahead: 5 }))).toEqual({
			kind: "nothing",
		});
		expect(pushPlan(branch())).toEqual({ kind: "nothing" });
		expect(pushPlan(branch(), 1)).toMatchObject({ kind: "ready", commits: 1 });
	});

	it("says it's behind rather than be refused", () => {
		expect(pushPlan(branch({ ahead: 1, behind: 2 }))).toEqual({
			kind: "behind",
			upstream: "origin/fix/login",
			commits: 2,
		});
		// Behind the branch it was made from doesn't stop its own.
		expect(pushPlan(branch({ upstream: "origin/main", unpushed: 1, behind: 4 }))).toMatchObject(
			{
				kind: "ready",
			}
		);
	});

	it("asks first for a branch others start from", () => {
		const on = (name: string, bases = ["origin/main", "origin/release/2"]) =>
			pushPlan(branch({ branch: name, upstream: `origin/${name}`, ahead: 1, bases }));
		expect(on("main")).toMatchObject({ asks: true });
		expect(on("master", [])).toMatchObject({ asks: true });
		expect(on("release/2")).toMatchObject({ asks: true });
		expect(on("fix")).toMatchObject({ asks: false });
		expect(baseName("origin/release/2")).toBe("release/2");
	});
});

const CAN = { terminals: true } as never;
const view = (
	over: { os?: "macos" | "windows"; protocol?: number | null; container?: boolean } = {}
) => {
	const { os = "macos", protocol = 94, container = false } = over;
	return applySnapshot({
		seq: 1,
		entities: entities({
			devices: [device({ id: "d1", name: "Mac", os })],
			links: [link({ id: "l1", name: "Mac", device: "d1", protocol, capabilities: CAN })],
			workspaces: [
				workspace({
					id: "w1",
					device: "d1",
					location: container
						? { type: "container", instance: "c", path: "/work" }
						: { type: "folder", path: "/code" },
				}),
			],
			agents: [
				agent({ id: "lead", workspace: "w1", control: "held" as never }),
				agent({ id: "sub", workspace: "w1", parent: "lead", control: "held" as never }),
				agent({ id: "seen", workspace: "w1", control: "observed" }),
			],
		}),
	} as never) as ViewState;
};

describe("gitRunner", () => {
	it("runs for the agent, and for a sub-agent's lead", () => {
		expect(gitRunner(view(), "lead")).toEqual({ agent: "lead", shell: "sh" });
		expect(gitRunner(view(), "sub")).toEqual({ agent: "lead", shell: "sh" });
		expect(gitRunner(view({ os: "windows" }), "lead")).toMatchObject({ shell: "git_bash" });
	});

	it("says why it can't", () => {
		const why = (state: ViewState, id = "lead") => gitRunner(state, id).blocked;
		expect(why(view(), "seen")).toBe("This agent is in a terminal, so commit and push there.");
		expect(why(view({ container: true }))).toMatch(/no commands in containers yet/);
		expect(why(view({ protocol: 40 }))).toBe("Commit and Push need a newer maxd on Mac.");
		expect(why(view({ protocol: null }))).toBe("Mac isn't connected.");
		expect(why(view(), "gone")).toMatch(/isn't here/);
	});

	it("says whether the agent can still do it itself", () => {
		const can = (state: ViewState, id = "lead") => {
			const runner = gitRunner(state, id);
			return runner.blocked !== undefined && runner.agentCan === true;
		};
		expect(can(view({ container: true }))).toBe(true);
		expect(can(view({ protocol: 40 }))).toBe(true);
		expect(can(view({ protocol: null }))).toBe(false);
		expect(can(view(), "seen")).toBe(false);
	});
});

const exited = (code: number | null, over: Partial<ExitedStatus> = {}): ExitedStatus =>
	({ state: "exited", code, signal: null, ...over }) as ExitedStatus;

describe("the work", () => {
	const commit: GitStep = {
		kind: "commit",
		command: "git commit",
		message: "Fix it",
		branch: "b",
		first: true,
	};
	const push: GitStep = { kind: "push", command: "git push", branch: "b" };
	const set = (start?: () => Promise<{ error: string }>) => {
		const held: { text: string | null } = { text: null };
		const ends: ((status: ExitedStatus | null) => void)[] = [];
		const ran: string[] = [];
		const host = {
			start: vi.fn(async (_agent: string, command: string) => {
				if (start) return start();
				ran.push(command);
				return { terminal: `t${ran.length}` };
			}),
			watch: (_a: string, _t: string, ended: (status: ExitedStatus | null) => void) => {
				ends.push(ended);
				return () => {};
			},
			openPull: vi.fn<GitWorkHost["openPull"]>(async () => null),
			storage: {
				read: () => held.text,
				write: (text: string) => {
					held.text = text;
				},
			},
		};
		return { held, ends, ran, host, work: createGitWork(host) };
	};
	const tick = () => new Promise((done) => setTimeout(done));

	it("pushes only once the commit worked, and then drops what it used", async () => {
		const { work, ends, ran } = set();
		work.setMessage("a", "Fix it\n");
		work.tick("a", ["x.ts"], false);
		work.run("a", "lead", [commit, push]);
		await tick();
		expect(ran).toEqual(["git commit"]);
		expect(work.store.getState().runs.a).toMatchObject({ state: "running", terminal: "t1" });
		expect(runText(work.store.getState().runs.a!)).toBeNull();
		ends[0]!(exited(0));
		await tick();
		expect(ran).toEqual(["git commit", "git push"]);
		expect(draftOf(work.store.getState(), "a").message).toBe("");
		expect(leftOf(work.store.getState(), "a").size).toBe(0);
		ends[1]!(exited(0));
		expect(runText(work.store.getState().runs.a!)).toBe("Committed and pushed.");
		work.dismiss("a");
		expect(work.store.getState().runs.a).toBeUndefined();
	});

	it("stops at a commit that failed, and keeps the message and the ticks", async () => {
		const { work, ends, ran, held, host } = set();
		work.setMessage("a", "Fix it");
		work.tick("a", ["x.ts", "y.ts"], false);
		work.tick("a", ["y.ts"], true);
		work.run("a", "a", [commit, push]);
		await tick();
		ends[0]!(exited(1));
		await tick();
		expect(ran).toEqual(["git commit"]);
		expect(runText(work.store.getState().runs.a!)).toBe(
			"The commit didn't go through: exit 1."
		);
		expect([...leftOf(work.store.getState(), "a")]).toEqual(["x.ts"]);
		expect(held.text).toContain("Fix it");
		expect(draftOf(createGitWork(host).store.getState(), "a").message).toBe("Fix it");
	});

	it("says the commit is in when only the push failed", async () => {
		const { work, ends } = set();
		work.run("a", "a", [commit, push]);
		await tick();
		ends[0]!(exited(0));
		await tick();
		ends[1]!(exited(null, { stopped: true }));
		expect(runText(work.store.getState().runs.a!)).toBe(
			"Committed. The push didn't go through: Stopped."
		);
	});

	it("says so when another branch was checked out since you looked", async () => {
		const { work, ends, ran } = set();
		const said = () => runText(work.store.getState().runs.a!);
		work.setMessage("a", "Fix it");
		work.run("a", "a", [commit, push]);
		await tick();
		ends[0]!(exited(BRANCH_MOVED));
		await tick();
		expect(ran).toEqual(["git commit"]);
		expect(said()).toBe(
			"Nothing was committed, since b isn't checked out any more. Look at the changes again first."
		);
		expect(draftOf(work.store.getState(), "a").message).toBe("Fix it");
		// It was switched as the commit's hooks ran.
		work.run("a", "a", [commit, push]);
		await tick();
		ends[1]!(exited(0));
		await tick();
		ends[2]!(exited(BRANCH_MOVED));
		expect(said()).toBe(
			"Committed. Nothing was pushed, since b isn't checked out any more. Look at the changes again first."
		);
		work.run("a", "a", [{ ...commit, branch: null }]);
		await tick();
		ends[3]!(exited(BRANCH_MOVED));
		expect(said()).toMatch(/^Nothing was committed, since a branch is checked out now/);
	});

	it("keeps a message you went on typing, and takes no second start while one runs", async () => {
		const { work, ends, ran } = set();
		work.setMessage("a", "Fix it");
		work.run("a", "a", [commit]);
		work.run("a", "a", [commit]);
		await tick();
		expect(ran).toHaveLength(1);
		work.dismiss("a");
		expect(work.store.getState().runs.a).toBeDefined();
		work.setMessage("a", "The next one");
		ends[0]!(exited(0));
		expect(draftOf(work.store.getState(), "a").message).toBe("The next one");
	});

	it("says why a command didn't start, and that one was lost", async () => {
		const refused = set(async () => ({ error: "A phone can't do that." }));
		refused.work.run("a", "a", [push]);
		await tick();
		expect(runText(refused.work.store.getState().runs.a!)).toBe("A phone can't do that.");
		const { work, ends } = set();
		work.run("a", "a", [push]);
		await tick();
		ends[0]!(null);
		expect(runText(work.store.getState().runs.a!)).toMatch(/lost track of the command/);
	});

	const pull: NewPull = { head: "b", base: "main", title: "Fix", body: "", draft: false };
	const form = { branch: "b", title: "Fix", body: "", base: null, draft: false };

	it("opens a request only once the push worked, and then drops its form", async () => {
		const { work, ends, host } = set();
		host.openPull.mockResolvedValue({
			pull: { repo: "owner/repo", number: 7 },
			url: "https://github.com/owner/repo/pull/7",
			existing: false,
			link_problem: null,
		});
		work.setPull("a", form);
		work.run("a", "lead", [push, { kind: "open", pull }]);
		await tick();
		expect(host.openPull).not.toHaveBeenCalled();
		ends[0]!(exited(0));
		await tick();
		expect(host.openPull).toHaveBeenCalledExactlyOnceWith("lead", pull);
		expect(runText(work.store.getState().runs.a!)).toBe("Pushed. Opened PR #7.");
		expect(draftOf(work.store.getState(), "a").pull).toBeNull();
	});

	it("opens none when the push failed, and keeps the form through a refusal", async () => {
		const { work, ends, host } = set();
		work.setPull("a", form);
		work.run("a", "a", [push, { kind: "open", pull }]);
		await tick();
		ends[0]!(exited(1));
		await tick();
		expect(host.openPull).not.toHaveBeenCalled();
		host.openPull.mockRejectedValue(new Error("No commits between main and b"));
		work.run("a", "a", [{ kind: "open", pull }]);
		await tick();
		expect(work.store.getState().runs.a).toMatchObject({ state: "failed" });
		expect(runText(work.store.getState().runs.a!)).toBe("No commits between main and b");
		host.openPull.mockResolvedValue(null);
		work.run("a", "a", [{ kind: "open", pull }]);
		await tick();
		expect(runText(work.store.getState().runs.a!)).toMatch(/needs a newer maxd/);
		expect(draftOf(createGitWork(host).store.getState(), "a").pull).toEqual(form);
	});

	it("remembers the commits it made on a branch, for a request's text", async () => {
		const { work, ends } = set();
		const made = () => draftOf(work.store.getState(), "a").made;
		const again = async (over: Partial<Extract<GitStep, { kind: "commit" }>>) => {
			work.run("a", "a", [{ ...commit, ...over } as GitStep]);
			await tick();
			ends.at(-1)!(exited(0));
		};
		await again({});
		expect(made()).toEqual({ branch: "b", messages: ["Fix it"], whole: true });
		await again({ message: "More", first: false });
		expect(made()).toEqual({ branch: "b", messages: ["Fix it", "More"], whole: true });
		await again({ message: "Elsewhere", branch: "c", first: false });
		expect(made()).toEqual({ branch: "c", messages: ["Elsewhere"], whole: false });
	});

	it("forgets an agent that's gone, and reads a garbled store as empty", () => {
		const { work, held, host } = set();
		work.setMessage("a", "One");
		work.setMessage("b", "Two");
		work.drop(["a"]);
		expect(held.text).not.toContain("One");
		expect(held.text).toContain("Two");
		held.text = '{"b":{"message":3},"c"';
		work.reload();
		expect(work.store.getState().drafts).toEqual({});
		expect(createGitWork(host).store.getState().drafts).toEqual({});
	});
});

describe("watchRunEnd", () => {
	afterEach(() => void vi.useRealTimers());

	it("hears a command's end from a sample device, once", async () => {
		vi.useFakeTimers();
		const source = mockSource({ tick: false });
		const store = createViewStore();
		const stop = connectView(store, source);
		await vi.advanceTimersByTimeAsync(50);
		const result = await source.sessionRun("agent-cloud-docs", "git -C /code commit -m x", {
			private: true,
			fresh: true,
			size: { cols: 80, rows: 24 },
		});
		if (result.status !== "ok" || result.data.status !== "terminal_opened")
			throw new Error("no terminal");
		const { terminal } = result.data;
		const ended = vi.fn();
		watchRunEnd(source, store, "agent-cloud-docs", terminal, ended);
		expect(ended).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(ended).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ state: "exited", code: 0 })
		);
		stop();
	});
});

// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where a branch's push goes and whether there's one to make, which agent
// a git command runs for, and why one can't run. The same on every client.

import type { AgentId, Changes } from "../bindings";
import { t } from "../i18n";
import { shellOn } from "../settings/windows-shell";
import { runnerOf } from "../terminal/runner";
import type { ViewState } from "../view/replica";
import { deviceName } from "../view/select";
import type { CommandShell, PushTarget } from "./git-commands";

type Branch = Pick<
	Changes,
	"branch" | "head" | "upstream" | "ahead" | "behind" | "unpushed" | "bases"
>;

/** A base as its forge names it, "main" for "origin/main". */
export const baseName = (base: string): string => base.slice(base.indexOf("/") + 1);

/** Whether a branch is one others start from, which takes changes through a review. */
const isShared = (branch: string, bases: readonly string[]): boolean =>
	branch === "main" || branch === "master" || bases.some((base) => baseName(base) === branch);

/**
 * Where the branch's push goes: the remote branch it follows, or one of
 * its own name on that remote or on `origin`. A branch made from
 * `origin/main` often follows it, and pushing there would skip review, so
 * that one gets its own name too. Null on no branch.
 */
export const pushTarget = ({ branch, upstream, bases }: Branch): PushTarget | null => {
	if (branch === null) return null;
	const own = (remote: string): PushTarget => ({ remote, branch, to: branch, follow: true });
	if (upstream === null) return own("origin");
	if (upstream.endsWith(`/${branch}`))
		return { ...own(upstream.slice(0, -branch.length - 1)), follow: false };
	const cut = upstream.indexOf("/");
	// A local branch it follows is on no remote.
	if (cut < 0) return own("origin");
	const [remote, to] = [upstream.slice(0, cut), upstream.slice(cut + 1)];
	return isShared(to, bases) ? own(remote) : { remote, branch, to, follow: false };
};

/** What Push would do now. */
export type PushPlan =
	| {
			readonly kind: "ready";
			readonly target: PushTarget;
			/** The commits it sends. */
			readonly commits: number;
			/** Whether to ask first, since the branch is one others start from. */
			readonly asks: boolean;
	  }
	/** The remote branch has commits this one doesn't, so it would refuse. */
	| { readonly kind: "behind"; readonly upstream: string; readonly commits: number }
	/** The remote has everything, or there's no branch. */
	| { readonly kind: "nothing" };

/** What Push would do, once `more` commits from here are on the branch. */
export const pushPlan = (changes: Branch, more = 0): PushPlan => {
	const target = pushTarget(changes);
	if (!target || (changes.head === null && more === 0)) return { kind: "nothing" };
	const { upstream, behind } = changes;
	if (!target.follow && upstream !== null && behind > 0)
		return { kind: "behind", upstream, commits: behind };
	const commits = (target.follow ? changes.unpushed : changes.ahead) + more;
	if (commits === 0) return { kind: "nothing" };
	return { kind: "ready", target, commits, asks: isShared(target.to, changes.bases) };
};

/** The agent a git command runs for and the shell it's written for, or why none can run. */
export type GitRunner =
	| { readonly agent: AgentId; readonly shell: CommandShell; readonly blocked?: undefined }
	| {
			readonly blocked: string;
			/** Whether the agent can still run them itself, so you can ask it to. */
			readonly agentCan?: boolean;
	  };

/**
 * Who runs the commands for an agent's checkout. A sub-agent works in its
 * lead's folder, where only the lead has a shell.
 */
export const gitRunner = (view: ViewState, id: AgentId): GitRunner => {
	const runner = runnerOf(view, id);
	switch (runner.blocked) {
		case "gone":
			return { blocked: t("This agent isn't here. It may still be starting.") };
		case "terminal":
			return { blocked: t("This agent is in a terminal, so commit and push there.") };
		case "container":
			return {
				blocked: t(
					"MaxHQ runs no commands in containers yet. Ask the agent to commit and push."
				),
				agentCan: true,
			};
		case "away":
			return {
				blocked: t("{{error_device}} isn't connected.", {
					error_device: deviceName(view, runner.workspace.device),
				}),
			};
		case "old":
			return {
				blocked: t("Commit and Push need a newer maxd on {{device}}.", {
					device: deviceName(view, runner.workspace.device),
				}),
				agentCan: true,
			};
		case undefined:
			return { agent: runner.agent.id, shell: shellOn(view, runner.workspace.device) };
	}
};

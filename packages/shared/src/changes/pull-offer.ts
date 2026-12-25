// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Opening a pull or merge request from the Changes view: whether there's
// one to open for the branch, whether your sign-in can open it, what its
// form starts with, and what came of it in words.

import {
	type Agent,
	type AgentId,
	type Changes,
	type Forge,
	OPEN_PULL_SINCE,
	type OpenedPull,
	type PullLink,
	type Timestamp,
} from "../bindings";
import { agentRepoRef } from "../forge/sign-ins";
import { type ForgeTerms, forgeTerms } from "../forge/terms";
import { t } from "../i18n";
import { holderBefore, pullSignIn, pullSignInReason } from "../pulls/devices";
import { shownPulls } from "../pulls/links";
import type { ViewState } from "../view/replica";
import { cleanMessage } from "./git-commands";
import { baseName, pushTarget } from "./git-state";

/** The longest title and text a forge takes, as maxd checks them. */
export const MAX_PULL_TITLE = 255;
export const MAX_PULL_BODY = 65_536;

/** The agent's words for a pull request, or null for a project on no forge the app knows. */
export const agentTerms = (view: ViewState, agent: AgentId): ForgeTerms | null => {
	const forge = agentRepoRef(view, agent)?.forge;
	return forge ? forgeTerms(forge) : null;
};

/** Why a device from before requests opened from here can't open one. */
export const needsNewer = (): string =>
	t("The device that holds your sign-in needs a newer maxd to open one.");

/** Why your sign-in can't open a request for now. */
export type SignInBlock = {
	readonly why: string;
	/** The forge to sign in to, or null when a device has to come back. */
	readonly signIn: Forge | null;
};

/**
 * Why your sign-in can't open a request for the agent's work, or null when
 * it can. It's asked before a push, which would go out for nothing.
 */
export const signInBlock = (
	view: ViewState,
	now: Timestamp,
	agent: AgentId
): SignInBlock | null => {
	const repo = agentRepoRef(view, agent);
	if (!repo) return null;
	const signIn = pullSignIn(view, now, repo);
	const why = pullSignInReason(repo, signIn, "open");
	if (why !== null) return { why, signIn: signIn.state === "offline" ? null : repo.forge };
	return holderBefore(view, signIn, OPEN_PULL_SINCE) ? { why: needsNewer(), signIn: null } : null;
};

type Branch = Pick<
	Changes,
	"branch" | "head" | "base" | "upstream" | "ahead" | "behind" | "unpushed" | "bases"
>;

/** What there is to open for a branch. */
export type PullOffer =
	/** One is open already, and linked to the agent. */
	| { readonly kind: "open"; readonly link: PullLink }
	| {
			readonly kind: "offer";
			/** The branch's name on the remote. */
			readonly head: string;
			/** The branches it can go into, as the forge names them. */
			readonly bases: readonly string[];
			/** The one picked at first. */
			readonly base: string;
			/** Whether commits have to go to the remote first. */
			readonly pushes: boolean;
	  }
	| { readonly kind: "none" };

/**
 * What to offer for the branch: the request that's open for it, or a new
 * one. A branch others start from has none, and neither has one with no
 * commits that git knows of, since a forge refuses an empty one.
 */
export const pullOffer = (changes: Branch, agent: Agent | undefined): PullOffer => {
	const target = pushTarget(changes);
	if (!target || changes.head === null) return { kind: "none" };
	const head = target.to;
	const open = agent
		? shownPulls(agent).find(
				(link) => link.snapshot?.state === "open" && link.snapshot.head === head
			)
		: undefined;
	if (open) return { kind: "open", link: open };
	const bases = [...new Set(changes.bases.map(baseName))];
	if (bases.length === 0 || bases.includes(head) || head === "main" || head === "master")
		return { kind: "none" };
	const unsent = target.follow ? changes.unpushed : changes.ahead;
	// One that follows nothing of its own has nothing on the remote either.
	if (target.follow && unsent === 0) return { kind: "none" };
	const compared = changes.base === null ? null : baseName(changes.base);
	return {
		kind: "offer",
		head,
		bases,
		base: compared !== null && bases.includes(compared) ? compared : bases[0]!,
		pushes: unsent > 0,
	};
};

/** A commit made from here on a branch that had none of its own. */
export type MadeCommits = {
	readonly branch: string;
	/** The messages, oldest first. Null once it's not known to be all of them. */
	readonly messages: readonly string[];
	/** Whether the branch had no commits of its own before the first. */
	readonly whole: boolean;
};

/** What the form starts with. */
export type PullText = { readonly title: string; readonly body: string };

// "fix/login-page" as "Fix login page".
const nameText = (branch: string): string => {
	const words = branch.replace(/[/_-]+/g, " ").trim();
	return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * The title and text to start from: the commit's message when the branch
 * has one commit and it was made here, else the branch's name.
 */
export const startingText = (
	branch: string,
	made: MadeCommits | null,
	unpushed: number
): PullText => {
	const only = made?.branch === branch && made.whole && unpushed <= 1 ? made.messages : [];
	const [first = "", ...rest] = only.length === 1 ? cleanMessage(only[0]!).split("\n") : [];
	const title = first === "" ? nameText(branch) : first;
	return { title: title.slice(0, MAX_PULL_TITLE), body: rest.join("\n").trim() };
};

/** What came of opening one, in words. It's open whatever these say. */
export const openedText = (opened: OpenedPull, terms: ForgeTerms): string => {
	const pull = terms.numbered(opened.pull.number);
	const what = opened.existing
		? t("{{pull}} was open already.", { pull })
		: t("Opened {{pull}}.", { pull });
	return opened.link_problem === null
		? what
		: `${what} ${t("It isn't linked to this agent: {{why}}", { why: opened.link_problem })}`;
};

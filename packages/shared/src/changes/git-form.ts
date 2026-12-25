// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What's left to do with an agent's work, and the two forms that do it: the
// commit with its ticked files, and the pull or merge request. Each gives
// the steps its button starts, so every client runs the same commands.

import type { AgentId, ChangedFile, Changes, Forge } from "../bindings";
import { formatNumber, t } from "../i18n";
import { cleanMessage, commitCommand, pushCommand } from "./git-commands";
import { type GitRunner, pushPlan, type PushPlan } from "./git-state";
import type { GitDraft, GitStep, PullDraft } from "./git-work";
import { type PullOffer, type SignInBlock, startingText } from "./pull-offer";

/** The agent that runs the commands, and its shell. */
type Runner = Extract<GitRunner, { readonly shell: unknown }>;
type ReadyPush = Extract<PushPlan, { readonly kind: "ready" }>;
type BehindPush = Extract<PushPlan, { readonly kind: "behind" }>;
export type NewPullOffer = Extract<PullOffer, { readonly kind: "offer" }>;

/** One thing left to do with the work. */
export type LeftStep =
	| { readonly kind: "commit" }
	| { readonly kind: "push"; readonly plan: ReadyPush | BehindPush }
	| { readonly kind: "pull"; readonly offer: NewPullOffer };

/**
 * What's left to do, in the order it's done: commit, push, then open a
 * request. `uncommitted` counts the files that aren't committed, or is null
 * while that isn't known, when there may be some.
 */
export const stepsLeft = (
	changes: Changes,
	uncommitted: number | null,
	offer: PullOffer
): LeftStep[] => {
	const plan = pushPlan(changes);
	return [
		...(uncommitted === 0 ? [] : [{ kind: "commit" } as const]),
		...(plan.kind === "nothing" ? [] : [{ kind: "push", plan } as const]),
		...(offer.kind === "offer" ? [{ kind: "pull", offer } as const] : []),
	];
};

/** Why a branch that's behind can't be pushed. */
export const behindText = (plan: BehindPush): string =>
	t(
		"{{upstream}} has {{countText}} commits this branch doesn't. Bring them in first, then push.",
		{
			upstream: plan.upstream,
			count: plan.commits,
			countText: formatNumber(plan.commits),
		}
	);

/**
 * Why a commit or a push can't be done for now, whoever asks, or null. The
 * request's form says its own.
 */
export const stuckText = (step: LeftStep, runner: GitRunner): string | null =>
	step.kind === "pull"
		? null
		: runner.blocked !== undefined
			? runner.blocked
			: step.kind === "push" && step.plan.kind === "behind"
				? behindText(step.plan)
				: null;

/**
 * What to ask the agent when MaxHQ can't run a command for it, in your own
 * words and language, since it goes in your message.
 */
export const askText = (kind: "commit" | "push"): string =>
	kind === "commit"
		? t("Commit your changes with a message that says what they do.")
		: t("Push this branch.");

/** What a push sends and where it goes. */
export const pushText = ({ target, commits }: ReadyPush): string =>
	t("Push {{countText}} commits to {{branch}}", {
		count: commits,
		countText: formatNumber(commits),
		branch: `${target.remote}/${target.to}`,
	});

/** What to ask before a push to a branch others start from. */
export const pushQuestion = (branch: string) => ({
	title: t("Push to {{branch}}?", { branch }),
	detail: t("Others start from this branch, and a push goes there without a review."),
	action: t("Push"),
});

/** The step that pushes. */
export const pushStep = (runner: Runner, changes: Changes, { target }: ReadyPush): GitStep => ({
	kind: "push",
	command: pushCommand(runner.shell, changes.root, target),
	branch: target.branch,
});

/** The commit form as it stands. */
export type CommitForm = {
	/** The files that can go in, which is all but the ones in conflict. */
	readonly able: readonly ChangedFile[];
	/** The paths of the ticked ones. */
	readonly picked: ReadonlySet<string>;
	readonly conflicts: number;
	/** Whether there's a message and a file to commit. */
	readonly ready: boolean;
	/** What a push would do with the commit on the branch. */
	readonly after: PushPlan;
};

/** The form for what isn't committed, with the files you unticked and your message. */
export const commitForm = (
	changes: Changes,
	left: ReadonlySet<string>,
	message: string
): CommitForm => {
	const able = changes.files.filter((file) => !file.conflict);
	const picked = new Set(able.flatMap(({ path }) => (left.has(path) ? [] : [path])));
	return {
		able,
		picked,
		conflicts: changes.files.length - able.length,
		ready: picked.size > 0 && cleanMessage(message) !== "",
		after: pushPlan(changes, 1),
	};
};

/** The steps that commit what's ticked, and push it with `push`, or why they can't. */
export const commitSteps = (
	runner: Runner,
	changes: Changes,
	{ picked, after }: CommitForm,
	message: string,
	push: boolean
):
	| { readonly steps: GitStep[]; readonly failure?: undefined }
	| { readonly failure: string; readonly steps?: undefined } => {
	const text = cleanMessage(message);
	const made = commitCommand(runner.shell, { changes, picked, message: text });
	if ("tooLong" in made)
		return {
			failure: t(
				"That's too many files for one command. Commit all of them, or fewer at a time."
			),
		};
	const commit: GitStep = {
		kind: "commit",
		command: made.command,
		message: text,
		branch: changes.branch,
		// Nothing of its own is on the remote and nothing waits to go.
		first: after.kind === "ready" && after.target.follow && after.commits === 1,
	};
	return {
		steps:
			push && after.kind === "ready" ? [commit, pushStep(runner, changes, after)] : [commit],
	};
};

/** What a request's form needs to know besides the branch. */
export type PullFacts = {
	readonly runner: GitRunner;
	/** Why your sign-in can't open it, or null when it can. */
	readonly block: SignInBlock | null;
	/** How many files aren't committed, or null while that isn't known. */
	readonly uncommitted: number | null;
};

/** The form for a pull or merge request as it stands. */
export type PullForm = {
	readonly draft: PullDraft;
	/** The branch it goes into. */
	readonly base: string;
	/** Why it can't open yet: your sign-in can't, or a push has to go first and can't. */
	readonly stuck: string | null;
	/** The forge you have to sign in to first, so its button does that, or null. */
	readonly signIn: Forge | null;
	/** That files stay out of it, or null when none do as far as that's known. */
	readonly note: string | null;
	readonly ready: boolean;
};

/** The form for `offer`, with what you typed for this branch or the text it starts with. */
export const pullForm = (
	changes: Changes,
	offer: NewPullOffer,
	{ pull, made }: GitDraft,
	{ runner, block, uncommitted }: PullFacts
): PullForm => {
	const branch = changes.branch ?? offer.head;
	const draft: PullDraft =
		pull?.branch === branch
			? pull
			: {
					branch,
					...startingText(branch, made, changes.unpushed),
					base: null,
					draft: false,
				};
	const plan = pushPlan(changes);
	const unpushable = !offer.pushes
		? null
		: runner.blocked !== undefined
			? runner.blocked
			: plan.kind === "behind"
				? behindText(plan)
				: null;
	const stuck = block?.why ?? unpushable;
	const loose = uncommitted ?? 0;
	return {
		draft,
		base: draft.base !== null && offer.bases.includes(draft.base) ? draft.base : offer.base,
		stuck,
		signIn: block?.signIn ?? null,
		note:
			loose > 0
				? t("{{countText}} files aren't committed, so they won't be in it.", {
						count: loose,
						countText: formatNumber(loose),
					})
				: null,
		ready: draft.title.trim() !== "" && stuck === null,
	};
};

/** The steps that open the request, after a push when commits wait, and the agent they run for. */
export const pullSteps = (
	agent: AgentId,
	runner: GitRunner,
	changes: Changes,
	{ head, pushes }: NewPullOffer,
	{ draft, base }: PullForm
): { readonly runner: AgentId; readonly steps: GitStep[] } => {
	const { title, body, draft: unready } = draft;
	const open: GitStep = {
		kind: "open",
		pull: { head, base, title: title.trim(), body, draft: unready },
	};
	if (runner.blocked !== undefined) return { runner: agent, steps: [open] };
	const plan = pushPlan(changes);
	return {
		runner: runner.agent,
		steps: pushes && plan.kind === "ready" ? [pushStep(runner, changes, plan), open] : [open],
	};
};

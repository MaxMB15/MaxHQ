// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The git work you start from the Changes view: what you typed for it, the
// files you left out, and the commands as they run. Each command runs as a
// card in the agent's conversation, and the next one starts only once the
// one before ended well, by its own exit code. The work goes on when the
// view closes, and what you typed stays on this device until it's used.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { AgentId, NewPull, OpenedPull, TerminalId } from "../bindings";
import type { DraftStorage } from "../composer/saved-drafts";
import { type ForgeTerms, forgeTerms } from "../forge/terms";
import { t } from "../i18n";
import { endedText, type ExitedStatus } from "../terminal/ended";
import type { Started } from "../terminal/start-run";
import { BRANCH_MOVED, cleanMessage } from "./git-commands";
import { type MadeCommits, openedText } from "./pull-offer";

/** One thing to do, in turn. */
export type GitStep =
	| {
			readonly kind: "commit";
			readonly command: string;
			readonly message: string;
			readonly branch: string | null;
			/** Whether the branch has no commits of its own yet. */
			readonly first: boolean;
	  }
	| { readonly kind: "push"; readonly command: string; readonly branch: string }
	/** Opens a pull or merge request, on the forge and not in a shell. */
	| { readonly kind: "open"; readonly pull: NewPull };

/** A step that runs a command. */
type ShellStep = Exclude<GitStep, { kind: "open" }>;

/** The work an agent's view started last. */
export type GitRun = {
	/** The agent whose conversation has the card, which is a sub-agent's lead. */
	readonly runner: AgentId;
	readonly step: GitStep;
	/** The terminal it runs in, once it has one. */
	readonly terminal: TerminalId | null;
	readonly state: "running" | "done" | "failed";
	/** Why it failed, in words. */
	readonly error: string | null;
	/** What the request it opened came to. */
	readonly opened: OpenedPull | null;
	/** The steps that worked before it. */
	readonly before: readonly GitStep["kind"][];
};

/** What you typed for an agent's work and haven't used. */
export type GitDraft = {
	readonly message: string;
	/** The pull request's form, for the branch it was filled in for. */
	readonly pull: PullDraft | null;
	/** The commits made from here, which a pull request's text starts from. */
	readonly made: MadeCommits | null;
};

/** A pull request's form. */
export type PullDraft = {
	readonly branch: string;
	readonly title: string;
	readonly body: string;
	/** The base you picked, or null for the one picked at first. */
	readonly base: string | null;
	readonly draft: boolean;
};

export type GitWorkState = {
	readonly runs: Readonly<Record<AgentId, GitRun>>;
	readonly drafts: Readonly<Record<AgentId, GitDraft>>;
	/** The files you unticked. Every other one is ticked, new ones too. */
	readonly left: Readonly<Record<AgentId, ReadonlySet<string>>>;
};

/** What the work needs from its client. */
export type GitWorkHost = {
	/** Runs a command in a fresh shell for an agent: its terminal, or why it didn't start. */
	readonly start: (agent: AgentId, command: string) => Promise<Started>;
	/**
	 * Hears once how the command in a terminal ended, or null when the
	 * device forgot it. Returns a call that stops.
	 */
	readonly watch: (
		agent: AgentId,
		terminal: TerminalId,
		ended: (status: ExitedStatus | null) => void
	) => () => void;
	/** Opens a request as you. Null when the device with your sign-in is too old. */
	readonly openPull: (agent: AgentId, pull: NewPull) => Promise<OpenedPull | null>;
	readonly storage: DraftStorage;
};

export type GitWork = {
	readonly store: StoreApi<GitWorkState>;
	readonly setMessage: (agent: AgentId, message: string) => void;
	/** Keeps the pull request's form, or drops it with null. */
	readonly setPull: (agent: AgentId, pull: PullDraft | null) => void;
	/** Ticks files, or unticks them. */
	readonly tick: (agent: AgentId, paths: readonly string[], on: boolean) => void;
	/**
	 * Does the steps in turn for an agent's checkout. Does nothing while
	 * the agent's work before still runs.
	 */
	readonly run: (agent: AgentId, runner: AgentId, steps: readonly GitStep[]) => void;
	/** Puts away how the last work went. */
	readonly dismiss: (agent: AgentId) => void;
	readonly drop: (agents: readonly AgentId[]) => void;
	readonly reload: () => void;
};

const NONE: ReadonlySet<string> = new Set();
const EMPTY: GitDraft = { message: "", pull: null, made: null };

export const draftOf = (state: GitWorkState, agent: AgentId): GitDraft =>
	state.drafts[agent] ?? EMPTY;

/** The files you unticked for an agent. */
export const leftOf = (state: GitWorkState, agent: AgentId): ReadonlySet<string> =>
	state.left[agent] ?? NONE;

const without = <T>(record: Readonly<Record<string, T>>, keys: readonly string[]) =>
	Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isPull = (value: unknown): value is PullDraft =>
	isRecord(value) &&
	[value.branch, value.title, value.body].every((part) => typeof part === "string") &&
	(value.base === null || typeof value.base === "string") &&
	typeof value.draft === "boolean";

const isMade = (value: unknown): value is MadeCommits =>
	isRecord(value) &&
	typeof value.branch === "string" &&
	typeof value.whole === "boolean" &&
	Array.isArray(value.messages) &&
	value.messages.every((one) => typeof one === "string");

// The stored drafts. A garbled store, or an entry that isn't one, reads as none.
const parse = (text: string | null): Readonly<Record<AgentId, GitDraft>> => {
	if (!text) return {};
	try {
		const value: unknown = JSON.parse(text);
		if (!isRecord(value)) return {};
		return Object.fromEntries(
			Object.entries(value).flatMap(([agent, saved]) => {
				if (!isRecord(saved) || typeof saved.message !== "string") return [];
				const pull = isPull(saved.pull) ? saved.pull : null;
				const made = isMade(saved.made) ? saved.made : null;
				return [[agent, { message: saved.message, pull, made }]];
			})
		);
	} catch {
		return {};
	}
};

// The command stopped before it did anything, since the agent had switched.
const movedText = ({ kind, branch }: ShellStep): string => {
	if (branch === null)
		return t(
			"Nothing was committed, since a branch is checked out now. Look at the changes again first."
		);
	return kind === "commit"
		? t(
				"Nothing was committed, since {{branch}} isn't checked out any more. Look at the changes again first.",
				{ branch }
			)
		: t(
				"Nothing was pushed, since {{branch}} isn't checked out any more. Look at the changes again first.",
				{ branch }
			);
};

const failedText = (step: ShellStep, status: ExitedStatus | null): string => {
	if (status === null)
		return t("The device lost track of the command. Look at the files to see how it went.");
	if (status.code === BRANCH_MOVED) return movedText(step);
	const how = endedText(status, null);
	return step.kind === "commit"
		? t("The commit didn't go through: {{how}}.", { how })
		: t("The push didn't go through: {{how}}.", { how });
};

const DOING: Record<GitStep["kind"], () => string> = {
	commit: () => t("Committing…"),
	push: () => t("Pushing…"),
	open: () => t("Opening it on the forge…"),
};

/** What a step does while it runs, in words. */
export const doingText = (run: Pick<GitRun, "step">): string => DOING[run.step.kind]();

/** What the last work came to, in words, or null while it runs. */
export const runText = (run: GitRun, terms: ForgeTerms = forgeTerms(null)): string | null => {
	if (run.state === "running") return null;
	const done = [...run.before, ...(run.state === "done" ? [run.step.kind] : [])];
	const good = done.includes("commit")
		? done.includes("push")
			? t("Committed and pushed.")
			: t("Committed.")
		: done.includes("push")
			? t("Pushed.")
			: null;
	return [good, run.opened && openedText(run.opened, terms), run.error]
		.filter((part) => part !== null)
		.join(" ");
};

export const createGitWork = (host: GitWorkHost): GitWork => {
	const read = () => {
		try {
			return parse(host.storage.read());
		} catch {
			// Unreadable storage holds no drafts.
			return {};
		}
	};
	const store = createStore<GitWorkState>(() => ({ runs: {}, drafts: read(), left: {} }));
	const stops = new Map<AgentId, () => void>();

	const write = (drafts: GitWorkState["drafts"]) => {
		store.setState({ drafts });
		try {
			host.storage.write(JSON.stringify(drafts));
		} catch {
			// Full or gone, so the drafts last only while the app runs.
		}
	};
	const setDraft = (agent: AgentId, draft: GitDraft) => {
		const rest = without(read(), [agent]);
		write(
			draft.message === "" && !draft.pull && !draft.made ? rest : { ...rest, [agent]: draft }
		);
	};
	const setRun = (agent: AgentId, run: GitRun) =>
		store.setState(({ runs }) => ({ runs: { ...runs, [agent]: run } }));

	// A commit that worked took the message along, unless you went on typing,
	// and the files you left out start over.
	const committed = (agent: AgentId, step: Extract<GitStep, { kind: "commit" }>) => {
		const { branch, first } = step;
		const draft = draftOf(store.getState(), agent);
		const used = cleanMessage(draft.message) === step.message;
		const before = draft.made?.branch === branch && !first ? draft.made : null;
		setDraft(agent, {
			...draft,
			message: used ? "" : draft.message,
			made:
				branch === null
					? null
					: {
							branch,
							// Two are enough to know there's more than one.
							messages: [...(before?.messages ?? []), step.message].slice(0, 2),
							whole: before ? before.whole : first,
						},
		});
		store.setState(({ left }) => ({ left: without(left, [agent]) }));
	};

	const open = async (agent: AgentId, run: GitRun, pull: NewPull): Promise<void> => {
		let error: string;
		try {
			const opened = await host.openPull(run.runner, pull);
			if (opened) {
				setDraft(agent, { ...draftOf(store.getState(), agent), pull: null });
				setRun(agent, { ...run, state: "done", opened });
				return;
			}
			error = t("The device that holds your sign-in needs a newer maxd to open one.");
		} catch (failure) {
			error = failure instanceof Error ? failure.message : String(failure);
		}
		setRun(agent, { ...run, state: "failed", error });
	};

	const go = async (
		agent: AgentId,
		runner: AgentId,
		steps: readonly GitStep[],
		before: readonly GitStep["kind"][]
	): Promise<void> => {
		const [step, ...rest] = steps;
		if (!step) return;
		const run: GitRun = {
			runner,
			step,
			terminal: null,
			state: "running",
			error: null,
			opened: null,
			before,
		};
		setRun(agent, run);
		if (step.kind === "open") return open(agent, run, step.pull);
		const started = await host.start(runner, step.command);
		if (started.error !== undefined) {
			setRun(agent, { ...run, state: "failed", error: started.error });
			return;
		}
		const { terminal } = started;
		setRun(agent, { ...run, terminal });
		let over = false;
		const stop = host.watch(runner, terminal, (status) => {
			if (over) return;
			over = true;
			stops.delete(agent);
			if (status?.code !== 0) {
				setRun(agent, {
					...run,
					terminal,
					state: "failed",
					error: failedText(step, status),
				});
				return;
			}
			if (step.kind === "commit") committed(agent, step);
			if (rest.length === 0) setRun(agent, { ...run, terminal, state: "done" });
			else void go(agent, runner, rest, [...before, step.kind]);
		});
		if (!over) stops.set(agent, stop);
	};

	return {
		store,
		setMessage: (agent, message) =>
			setDraft(agent, { ...draftOf(store.getState(), agent), message }),
		setPull: (agent, pull) => setDraft(agent, { ...draftOf(store.getState(), agent), pull }),
		tick: (agent, paths, on) => {
			const next = new Set(leftOf(store.getState(), agent));
			for (const path of paths) {
				if (on) next.delete(path);
				else next.add(path);
			}
			store.setState(({ left }) => ({ left: { ...left, [agent]: next } }));
		},
		run: (agent, runner, steps) => {
			if (store.getState().runs[agent]?.state !== "running")
				void go(agent, runner, steps, []);
		},
		dismiss: (agent) => {
			if (store.getState().runs[agent]?.state === "running") return;
			store.setState(({ runs }) => ({ runs: without(runs, [agent]) }));
		},
		drop: (agents) => {
			for (const agent of agents) {
				stops.get(agent)?.();
				stops.delete(agent);
			}
			const { runs, left } = store.getState();
			store.setState({ runs: without(runs, agents), left: without(left, agents) });
			const stored = read();
			if (agents.some((agent) => agent in stored)) write(without(stored, agents));
		},
		reload: () => store.setState({ drafts: read() }),
	};
};

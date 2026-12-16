// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The git work you start from the Changes view: what you typed for it, the
// files you left out, and the commands as they run. Each command runs as a
// card in the agent's conversation, and the next one starts only once the
// one before ended well, by its own exit code. The work goes on when the
// view closes, and what you typed stays on this device until it's used.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { AgentId, TerminalId } from "../bindings";
import type { DraftStorage } from "../composer/saved-drafts";
import { t } from "../i18n";
import { endedText, type ExitedStatus } from "../terminal/ended";
import { cleanMessage } from "./git-commands";

/** One thing to do, in turn. */
export type GitStep =
	| {
			readonly kind: "commit";
			readonly command: string;
			readonly message: string;
			readonly branch: string | null;
	  }
	| { readonly kind: "push"; readonly command: string };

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
	/** The steps that worked before it. */
	readonly before: readonly GitStep["kind"][];
};

/** What you typed for an agent's work and haven't used. */
export type GitDraft = {
	readonly message: string;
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
	readonly start: (
		agent: AgentId,
		command: string
	) => Promise<
		| { readonly terminal: TerminalId; readonly error?: undefined }
		| { readonly error: string; readonly terminal?: undefined }
	>;
	/**
	 * Hears once how the command in a terminal ended, or null when the
	 * device forgot it. Returns a call that stops.
	 */
	readonly watch: (
		agent: AgentId,
		terminal: TerminalId,
		ended: (status: ExitedStatus | null) => void
	) => () => void;
	readonly storage: DraftStorage;
};

export type GitWork = {
	readonly store: StoreApi<GitWorkState>;
	readonly setMessage: (agent: AgentId, message: string) => void;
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
const EMPTY: GitDraft = { message: "" };

export const draftOf = (state: GitWorkState, agent: AgentId): GitDraft =>
	state.drafts[agent] ?? EMPTY;

/** The files you unticked for an agent. */
export const leftOf = (state: GitWorkState, agent: AgentId): ReadonlySet<string> =>
	state.left[agent] ?? NONE;

const without = <T>(record: Readonly<Record<string, T>>, keys: readonly string[]) =>
	Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));

// The stored drafts. A garbled store, or an entry that isn't one, reads as none.
const parse = (text: string | null): Readonly<Record<AgentId, GitDraft>> => {
	if (!text) return {};
	try {
		const value: unknown = JSON.parse(text);
		if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>).flatMap(([agent, saved]) => {
				const message = (saved as { message?: unknown } | null)?.message;
				return typeof message === "string" ? [[agent, { message }]] : [];
			})
		);
	} catch {
		return {};
	}
};

const failedText = (kind: GitStep["kind"], status: ExitedStatus | null): string => {
	if (status === null)
		return t("The device lost track of the command. Look at the files to see how it went.");
	const how = endedText(status, null);
	return kind === "commit"
		? t("The commit didn't go through: {{how}}.", { how })
		: t("The push didn't go through: {{how}}.", { how });
};

/** What the last work came to, in words, or null while it runs. */
export const runText = (run: GitRun): string | null => {
	if (run.state === "running") return null;
	const done = [...run.before, ...(run.state === "done" ? [run.step.kind] : [])];
	const good = done.includes("commit")
		? done.includes("push")
			? t("Committed and pushed.")
			: t("Committed.")
		: done.includes("push")
			? t("Pushed.")
			: null;
	return [good, run.error].filter((part) => part !== null).join(" ");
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
		write(draft.message === "" ? rest : { ...rest, [agent]: draft });
	};
	const setRun = (agent: AgentId, run: GitRun) =>
		store.setState(({ runs }) => ({ runs: { ...runs, [agent]: run } }));

	// A commit that worked took the message along, unless you went on typing,
	// and the files you left out start over.
	const committed = (agent: AgentId, message: string) => {
		const draft = draftOf(store.getState(), agent);
		if (cleanMessage(draft.message) === message) setDraft(agent, { ...draft, message: "" });
		store.setState(({ left }) => ({ left: without(left, [agent]) }));
	};

	const go = async (
		agent: AgentId,
		runner: AgentId,
		steps: readonly GitStep[],
		before: readonly GitStep["kind"][]
	): Promise<void> => {
		const [step, ...rest] = steps;
		if (!step) return;
		const run: GitRun = { runner, step, terminal: null, state: "running", error: null, before };
		setRun(agent, run);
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
					error: failedText(step.kind, status),
				});
				return;
			}
			if (step.kind === "commit") committed(agent, step.message);
			if (rest.length === 0) setRun(agent, { ...run, terminal, state: "done" });
			else void go(agent, runner, rest, [...before, step.kind]);
		});
		if (!over) stops.set(agent, stop);
	};

	return {
		store,
		setMessage: (agent, message) =>
			setDraft(agent, { ...draftOf(store.getState(), agent), message }),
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

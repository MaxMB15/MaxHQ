// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Worktrees for agents in the sample data. Each is a folder of its own in
// the project of the folder it was started from, named after its branch.
// The project's setup command runs in it first, as a `!` run, and the
// agent's messages wait for it. One checkout's own git settings name
// programs you have to agree to, and a worktree you delete with its agent
// stays when the agent did anything or another one uses it.

import type {
	ActionOutcome,
	AgentId,
	AgentWorktree,
	Entity,
	ItemId,
	NewWorktree,
	TerminalId,
	UserInput,
	WorktreeSetup,
} from "../bindings";
import { nameOf } from "../folders/path";
import type { TerminalCalls } from "../terminal/requests";
import { DEFAULT_WORKTREE_KIT, type WorktreeKit } from "../workspaces/worktrees";
import type { MockTimelines } from "./mock-timeline";

type WorkspaceEntity = Extract<Entity, { entity: "workspace" }>;
type AgentEntity = Extract<Entity, { entity: "agent" }>;

/** The sample workspace whose repository's own git settings need your yes. */
export const UNTRUSTED_WORKSPACE = "ws-mac-comet";

/** The settings it names, and what stands for your yes to them. */
const UNTRUSTED = {
	settings: [
		"filter.assets.smudge = ./scripts/assets.sh fetch %f",
		"filter.assets.process = ./scripts/assets.sh serve",
	],
	token: "sample-worktree-trust",
};

/** What a start in a worktree of `from` asks first, or null when it needs no yes. */
export const mockTrustAsk = (asked: NewWorktree, from: Entity | undefined): ActionOutcome | null =>
	from?.entity === "workspace" &&
	from.id === UNTRUSTED_WORKSPACE &&
	asked.trusted !== UNTRUSTED.token
		? { status: "worktree_needs_trust", ...UNTRUSTED }
		: null;

/**
 * The worktree `agent` gets in `folder`, with what `kit` says, or null when
 * it wouldn't start in a folder.
 */
export const mockWorktree = (
	asked: NewWorktree,
	agent: string,
	from: Entity | undefined,
	folder: string,
	kit: WorktreeKit = DEFAULT_WORKTREE_KIT
): { workspace: WorkspaceEntity; branch: string; worktree: AgentWorktree } | null => {
	if (from?.entity !== "workspace" || from.location.type !== "folder") return null;
	const branch = asked.branch ?? `maxhq/${agent}`;
	const repo = from.location.path;
	const path = `${folder}/${nameOf(repo)}/${branch.replaceAll("/", "-")}`;
	return {
		branch,
		worktree: { path, repo, setup: kit.setup === null ? null : "running" },
		workspace: {
			entity: "workspace",
			id: `ws-worktree-${agent}`,
			project: from.project,
			device: from.device,
			location: { type: "folder", path },
		},
	};
};

/** What the setup commands need of the sample data around them. */
export type MockSetupContext = {
	readonly agentOf: (agent: AgentId) => AgentEntity | undefined;
	readonly entities: () => Iterable<Entity>;
	/** Says how an agent's setup command stands now. */
	readonly mark: (agent: AgentId, setup: WorktreeSetup) => void;
	readonly terminals: Pick<TerminalCalls, "openTerminal">;
	readonly timelines: Pick<MockTimelines, "post" | "amend">;
};

/** The setup commands of the sample's worktrees. */
export type MockSetups = {
	/** Runs `command` in the agent's new worktree. */
	readonly run: (agent: AgentId, command: string) => void;
	/** Hears a message for the agent, and keeps it while its setup command runs. */
	readonly hold: (agent: AgentId, input: UserInput) => void;
	/** Lets the agent go ahead. False when it doesn't wait. */
	readonly skip: (agent: AgentId) => boolean;
	/** Looks whether any ended, after each change. */
	readonly check: () => void;
	/** Whether the agent did anything that its worktree could hold. */
	readonly worked: (agent: AgentId) => boolean;
};

/** Why a worktree stays when its agent goes, or null when it goes too. */
export const mockKeptReason = (
	agent: AgentEntity,
	entities: Iterable<Entity>,
	worked: boolean
): string | null => {
	const shared = [...entities].some(
		(e) => e.entity === "agent" && e.id !== agent.id && e.workspace === agent.workspace
	);
	if (shared) return "Another agent uses it.";
	return worked ? "It has changes or commits that aren't pushed." : null;
};

/** The setup commands over the sample's terminals and timelines. */
export const mockSetups = (context: MockSetupContext): MockSetups => {
	const { agentOf, entities, mark, terminals, timelines } = context;
	const running = new Map<AgentId, TerminalId>();
	const held = new Map<AgentId, ItemId[]>();
	const busy = new Set<AgentId>();
	let messages = 0;
	const waits = (agent: AgentId) => agentOf(agent)?.worktree?.setup === "running";
	/** Lets the agent go: its messages are sent. */
	const over = (agent: AgentId, setup: WorktreeSetup) => {
		running.delete(agent);
		mark(agent, setup);
		for (const item of held.get(agent) ?? [])
			timelines.amend(agent, item, (one) =>
				one.kind === "user_message" && one.delivery === "queued"
					? { ...one, delivery: "sent", status: "completed" }
					: one
			);
		held.delete(agent);
	};
	return {
		run: (agent, command) => {
			void terminals
				.openTerminal(
					agent,
					{ type: "run", command, private: false },
					{ cols: 120, rows: 30 }
				)
				.then((result) => {
					if (result.status === "ok" && result.data.status === "terminal_opened")
						running.set(agent, result.data.terminal);
				});
		},
		hold: (agent, input) => {
			busy.add(agent);
			if (!waits(agent)) return;
			messages += 1;
			const id = `maxhq-memory-setup-${messages}`;
			held.set(agent, [...(held.get(agent) ?? []), id]);
			timelines.post(
				agent,
				{
					kind: "user_message",
					text: input.text,
					attachments: [],
					...(input.refs ? { refs: input.refs } : {}),
					delivery: "queued",
				},
				"pending",
				id
			);
		},
		skip: (agent) => {
			if (!waits(agent)) return false;
			over(agent, "skipped");
			return true;
		},
		check: () => {
			for (const [agent, id] of [...running]) {
				const terminal = [...entities()].find(
					(e) => e.entity === "terminal" && e.id === id
				);
				const code =
					terminal?.entity !== "terminal"
						? null
						: terminal.status.state === "exited"
							? terminal.status.code
							: undefined;
				if (code === undefined) continue;
				over(agent, code === 0 ? "done" : "failed");
				if (code === 0) continue;
				const why =
					code === null
						? "was stopped before it finished"
						: `failed with exit code ${code}`;
				timelines.post(agent, {
					kind: "notice",
					level: "warning",
					message: `The setup command for this agent's worktree ${why}. The agent started without it.`,
				});
			}
		},
		worked: (agent) => busy.has(agent),
	};
};

// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A Mac with one checkout and a worktree of it, for tests of the commands a
// project keeps. It holds terminals as `maxd` does: a run stays while it
// runs, and past its end only once it's a tab.

import type { ActionOutcome, Entity, ProjectCommand, Terminal, TerminalId } from "../bindings";
import type { DataSource } from "../data/source";
import type { CommandHost } from "../project-commands/runs";
import { applySnapshot } from "../view/replica";
import { createViewStore, type ViewStore } from "../view/store";
import { agent, device, entities, link, project, workspace } from "./build";

const DONE = { status: "done" } as const;

export const DEV: ProjectCommand = { name: "Dev", command: "pnpm dev", keeps_running: true };
export const TEST: ProjectCommand = { name: "Test", command: "pnpm test" };

/** The agents: two in the checkout, one in a worktree, a sub-agent, one in a terminal and one in a container. */
const agents = [
	agent({ id: "main", workspace: "w-main", control: "held" }),
	agent({ id: "beside", workspace: "w-main", control: "held" }),
	agent({ id: "tree", workspace: "w-tree", control: "held" }),
	agent({ id: "sub", workspace: "w-main", control: "held", parent: "main" }),
	agent({ id: "yours", workspace: "w-main", control: "observed" }),
	agent({ id: "boxed", workspace: "w-box", control: "held" }),
];

/** The entities around them, with `commands` kept for the project. */
export const commandEntities = (
	commands: readonly ProjectCommand[] = [DEV, TEST],
	protocol = 132
): Entity[] => [
	...entities({
		devices: [device({ id: "mac", name: "Mac" })],
		links: [
			link({
				id: "l1",
				name: "Mac",
				device: "mac",
				protocol,
				capabilities: {
					transfers: true,
					tunnels: true,
					workspaces: true,
					terminals: true,
				} as never,
			}),
		],
		projects: [project("p1", "Example App")],
		workspaces: [
			workspace({ id: "w-main", device: "mac", project: "p1" }),
			workspace({ id: "w-tree", device: "mac", project: "p1" }),
			workspace({
				id: "w-box",
				device: "mac",
				project: "p1",
				location: { type: "container", instance: "box", path: "/work/w-main" },
			}),
		],
		agents,
	}),
	{
		entity: "project_settings",
		project: "p1",
		device: "mac",
		resume_on_restart: true,
		ignored_ports: [],
		git_author: null,
		commands: [...commands],
	},
];

/** A device for the runner: what it was asked, and its terminals. */
export type FakeDevice = {
	readonly view: ViewStore;
	readonly source: CommandHost["source"];
	/** Each request in turn, such as "run main pnpm dev". */
	readonly asked: readonly string[];
	readonly terminals: () => readonly Terminal[];
	/** Ends what runs in a terminal. */
	readonly end: (id: TerminalId, code: number) => void;
	/** Adds a terminal of your own. */
	readonly hold: (terminal: Partial<Terminal> & Pick<Terminal, "id" | "agent" | "kind">) => void;
};

/** `stops` says whether what it runs ends on Ctrl-C. */
export const fakeDevice = (stops = true): FakeDevice => {
	const view = createViewStore();
	const asked: string[] = [];
	let terminals: Terminal[] = [];
	let opened = 0;
	const show = (next: Terminal[]) => {
		terminals = next;
		view.setState({
			view: applySnapshot({
				seq: opened,
				entities: [
					...commandEntities(),
					...terminals.map((one) => ({ entity: "terminal" as const, ...one })),
				],
			} as never),
			status: { state: "ready" },
		});
	};
	const hold: FakeDevice["hold"] = (terminal) => {
		opened += 1;
		show([
			...terminals,
			{
				device: "mac",
				moved: false,
				title: "",
				cwd: "/work",
				status: { state: "running" },
				password_prompt: false,
				started_at: opened,
				cols: 80,
				rows: 24,
				...terminal,
			},
		]);
	};
	const end = (id: TerminalId, code: number | null, stopped = false) =>
		show(
			terminals
				.map((one) =>
					one.id === id
						? {
								...one,
								busy: false,
								status:
									one.kind.type === "run"
										? {
												state: "exited" as const,
												code,
												signal: code === null ? 2 : null,
												stopped,
											}
										: one.status,
							}
						: one
				)
				.filter((one) => one.status.state === "running" || one.moved)
		);
	const answer = async (outcome: ActionOutcome = DONE) =>
		({ status: "ok", data: outcome }) as const;
	const source: Pick<DataSource, keyof CommandHost["source"]> = {
		openTerminal: async () => answer({ status: "refused", reason: "Not used" }),
		sessionRun: async (id, command, options) => {
			asked.push(`run ${id} ${command}${options.private && options.fresh ? "" : " shared"}`);
			const terminal = `t${opened + 1}`;
			hold({ id: terminal, agent: id, kind: { type: "run", command, private: true } });
			return answer({ status: "terminal_opened", terminal });
		},
		moveTerminal: async (id) => {
			asked.push(`move ${id}`);
			show(terminals.map((one) => (one.id === id ? { ...one, moved: true } : one)));
			return answer();
		},
		renameTerminal: async (id, title) => {
			asked.push(`name ${id} ${title}`);
			show(terminals.map((one) => (one.id === id ? { ...one, title } : one)));
			return answer();
		},
		interruptTerminal: async (id, force) => {
			asked.push(`${force ? "kill" : "stop"} ${id}`);
			if (stops || force) end(id, null, true);
			return answer();
		},
		closeTerminal: async (id) => {
			asked.push(`close ${id}`);
			show(terminals.filter((one) => one.id !== id));
			return answer();
		},
	};
	show([]);
	return { view, source, asked, terminals: () => terminals, end, hold };
};

// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { fakeSource, heldAgent, installBrowserFakes, remoteLink } from "@/composer/testing";
import { panesOf } from "@/layout/panes";
import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import type {
	Agent,
	DeviceLink,
	ItemBody,
	RewindFiles,
	RewindList,
	RewindPlan,
	Rewound,
	RewoundFiles,
	TimelineItem,
} from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { entities, workspace } from "@maxhq/shared/test/build";
import { applyUpdate } from "@maxhq/shared/timeline/apply";
import { timelineItem, wentBack } from "@maxhq/shared/timeline/build";
import { createTimelineStore } from "@maxhq/shared/timeline/store";

import { ItemBodyView } from "./item-row";
import { RewindHost } from "./rewind-dialog";

beforeAll(installBrowserFakes);
beforeEach(() => void quoteInbox.take("a1"));

const none: RewindList = { count: 0, items: [] };
const PLAN: RewindPlan = {
	text: "Fix it",
	refs: [],
	attachments: [],
	replies: 2,
	messages: 1,
	session: "copy",
	asks_again: false,
	stays: {
		commands: none,
		commits: none,
		pushes: none,
		pulls: none,
		messages: none,
		tools: none,
		subagents: none,
		files: none,
		outside: none,
		running_stops: false,
	},
};

const you = (delivery: "sent" | "steer" = "sent"): ItemBody => ({
	kind: "user_message",
	text: "Fix it",
	attachments: [],
	refs: [],
	delivery,
});

// Items on an agent's timeline, with what the source answers.
const show = (
	items: TimelineItem[],
	calls: Partial<DataSource> = {},
	{ over = {}, link }: { over?: Partial<Agent>; link?: Partial<DeviceLink> } = {}
) => {
	const to = remoteLink(link);
	const agent = heldAgent(over);
	const fake = fakeSource({
		agent,
		links: [to],
		more: entities({ workspaces: [workspace({ id: agent.workspace, device: to.device! })] }),
	});
	const store = createTimelineStore();
	store.setState(
		applyUpdate(store.getState(), { type: "reset", seq: 1, items, has_older: false })
	);
	const row: RowContext = {
		agent: agent.id,
		vendor: agent.vendor,
		timeline: store,
		readOnly: false,
		remote: false,
		answer: async () => ({ status: "ok", data: { status: "done" } }),
		subAgentsShown: false,
		toggleSubAgents: () => {},
	};
	let services: Services;
	const Window = () => {
		services = useServices();
		return null;
	};
	render(
		<ServicesProvider source={{ ...fake.source, ...calls }}>
			<Window />
			<RowProvider value={row}>
				{items.map((item) => (
					<ItemBodyView key={item.id} item={item} />
				))}
			</RowProvider>
			<RewindHost />
		</ServicesProvider>
	);
	return { agent, services: services!, open: vi.spyOn(panesOf(services!), "open") };
};

const MESSAGE = timelineItem(you(), { id: "u1", turn: "t1" });
const button = () => screen.findByRole("button", { name: "Edit from here" });
const dialog = async () => within(await screen.findByRole("dialog"));

const ask = async (
	calls: Partial<DataSource>,
	rest?: { over?: Partial<Agent>; link?: Partial<DeviceLink> }
) => {
	const shown = show([MESSAGE], calls, rest);
	fireEvent.click(await button());
	return { ...shown, asked: await dialog() };
};

describe("Edit from here", () => {
	it("says what goes, goes back, and hands the message to the composer", async () => {
		let done: (went: Rewound | null) => void = () => {};
		const rewindAgent = vi.fn(() => new Promise<Rewound | null>((resolve) => (done = resolve)));
		const { agent, asked } = await ask({ readRewind: async () => PLAN, rewindAgent });
		expect(await asked.findByText(/2 replies and 1 later message leave/)).toBeVisible();
		expect(
			asked.getByText(
				"The files stay as they are. Update maxd on devbox to put them back too."
			)
		).toBeVisible();
		// An agent that only talked gets a small dialog.
		expect(asked.queryByText(/already happened/)).toBeNull();
		expect(asked.queryByText(/can't undo what commands/)).toBeNull();

		const yes = asked.getByRole("button", { name: "Edit from here" });
		fireEvent.click(yes);
		const busy = await asked.findByRole("button", { name: "Going back" });
		fireEvent.click(busy);
		fireEvent.keyDown(busy, { key: "Escape" });
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		expect(rewindAgent).toHaveBeenCalledTimes(1);
		expect(rewindAgent).toHaveBeenCalledWith(agent.id, "t1");
		await act(async () => done({ files: null }));
		expect(quoteInbox.take(agent.id)).toEqual([{ rewound: PLAN, focus: true }]);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("lists what stays a click away, what still runs, and what the agent has after", async () => {
		const stays = {
			...PLAN.stays,
			commands: { count: 3, items: [{ item: "c1", text: "cargo test" }] },
			pushes: { count: 1, items: [{ item: "c2", text: "git push" }] },
			running: { count: 1, names: ["pnpm dev"] },
			running_stops: true,
		};
		const plan: RewindPlan = { ...PLAN, session: "summary", asks_again: true, stays };
		const { asked } = await ask(
			{ readRewind: async () => plan },
			{ over: { vendor: "cursor" } }
		);
		expect(await asked.findByText("This already happened and stays:")).toBeVisible();
		expect(asked.queryByText("cargo test")).toBeNull();
		const commands = asked.getByRole("button", { name: "3 commands" });
		fireEvent.click(commands);
		expect(commands).toHaveAttribute("aria-expanded", "true");
		expect(asked.getByRole("list", { name: "3 commands" })).toHaveTextContent(
			"cargo testAnd 2 more"
		);
		// One list at a time.
		fireEvent.click(asked.getByRole("button", { name: "1 push" }));
		expect(asked.getByRole("list")).toHaveTextContent("git push");
		expect(asked.getByText("pnpm dev still runs. Going back stops it.")).toBeVisible();
		expect(
			asked.getByText(/^Cursor can't go back to this point, so a new session/)
		).toBeVisible();
		expect(asked.getByText(/asks again for what you allowed/)).toBeVisible();
		expect(asked.getByText("MaxHQ can't undo what commands did elsewhere.")).toBeVisible();
	});

	it("shows a refusal in the dialog, with nothing to press but Close", async () => {
		const { asked } = await ask({
			readRewind: async () => {
				throw new Error("A message still waits for this agent.");
			},
		});
		expect(await asked.findByRole("alert")).toHaveTextContent(
			"A message still waits for this agent."
		);
		expect(asked.queryByRole("button", { name: "Edit from here" })).toBeNull();
		fireEvent.click(asked.getByRole("button", { name: "Close" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("stays open with the reason when it couldn't go back after all", async () => {
		const { agent, asked } = await ask({
			readRewind: async () => PLAN,
			rewindAgent: async () => {
				throw new Error("This agent is starting. Try again in a moment.");
			},
		});
		fireEvent.click(await asked.findByRole("button", { name: "Edit from here" }));
		expect(await asked.findByRole("alert")).toHaveTextContent("This agent is starting.");
		expect(asked.getByRole("button", { name: "Edit from here" })).toBeEnabled();
		expect(quoteInbox.take(agent.id)).toEqual([]);
	});

	it("says the device needs an update, on the button when it knows and else in the dialog", async () => {
		const { asked } = await ask({ readRewind: async () => null });
		expect(await asked.findByText("Update maxd on devbox to edit from here.")).toBeVisible();
	});

	it("is grayed out with the reason while the agent works or its maxd is too old", async () => {
		const readRewind = vi.fn(async () => PLAN);
		show([MESSAGE], { readRewind }, { over: { activity: { state: "busy" } } });
		const works = await button();
		expect(works).toHaveAttribute("aria-disabled", "true");
		fireEvent.click(works);
		act(() => works.focus());
		expect(await screen.findByText(/^This agent is working\./)).toBeInTheDocument();
		expect(readRewind).not.toHaveBeenCalled();
	});

	it("is grayed out on a device whose maxd is too old", async () => {
		show([MESSAGE], {}, { link: { protocol: 100 } });
		const old = await button();
		await waitFor(() => expect(old).toHaveAttribute("aria-disabled", "true"));
		act(() => old.focus());
		expect(
			await screen.findByText("Update maxd on devbox to edit from here.")
		).toBeInTheDocument();
	});

	it("isn't on a steered message, nor on one in a sub-agent or a terminal", async () => {
		const steered = timelineItem(you("steer"), { id: "u1", turn: "t1" });
		const shown = [
			show([steered]),
			show([MESSAGE], {}, { over: { parent: "lead" } }),
			show([MESSAGE], {}, { over: { control: "observed" } }),
		];
		for (const { services } of shown)
			await waitFor(() => expect(services.view.getState().view.tables.agent.size).toBe(1));
		expect(screen.queryByRole("button", { name: "Edit from here" })).toBeNull();
	});
});

describe("the line where an agent went back", () => {
	const line = (over: object = {}) =>
		timelineItem({ ...wentBack("copy"), ...over } as ItemBody, { id: "line", started_at: 1 });

	it("undoes it, and has the composer take the message out again", async () => {
		const undoRewind = vi.fn(async () => ({ files: null }));
		const { agent } = show([line()], { undoRewind });
		expect(await screen.findByText(/^Took the conversation back to here at/)).toBeVisible();
		expect(screen.queryByRole("button", { name: "Open what was here before" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Undo" }));
		await waitFor(() =>
			expect(quoteInbox.take(agent.id)).toEqual([{ rewound: null, focus: true }])
		);
		expect(undoRewind).toHaveBeenCalledWith(agent.id);
	});

	it("says why it couldn't, and leaves the composer alone", async () => {
		const { agent } = show([line()], {
			undoRewind: async () => {
				throw new Error("A message went to the agent since.");
			},
		});
		fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("A message went to the agent");
		expect(quoteInbox.take(agent.id)).toEqual([]);
	});

	it("opens what was there as a new agent once it can't be undone", async () => {
		const openRewound = vi.fn(async () => "agent-left");
		const { agent, open } = show([line({ undo: false, open: true })], { openRewound });
		expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
		fireEvent.click(await screen.findByRole("button", { name: "Open what was here before" }));
		await waitFor(() => expect(open).toHaveBeenCalledWith("agent-left", { split: true }));
		expect(openRewound).toHaveBeenCalledWith(agent.id, "line");
		expect(quoteInbox.take("agent-left")).toEqual([{ focus: true }]);
	});

	it("has neither when the CLI can't bring it back", async () => {
		show([line({ undo: false, open: false })]);
		expect(await screen.findByText(/left the conversation/)).toBeVisible();
		expect(screen.queryByRole("button")).toBeNull();
	});
});

const LISTS: RewindFiles = {
	kind: "changed",
	list: "list-1",
	back: {
		count: 2,
		files: [
			{ id: 0, path: "src/meter.rs", change: "change", by: { who: "turns" }, edited: true },
			{ id: 1, path: "Cargo.lock", change: "change", by: { who: "turns" }, edited: false },
		],
	},
	ask: {
		count: 1,
		files: [{ id: 2, path: "README.md", change: "change", by: { who: "since" }, edited: true }],
	},
	unsaved: { count: 1, files: [{ path: ".env.local", why: "secret" }] },
};

const DONE: RewoundFiles = { state: "done", put: 2, waiting: 0, left: { count: 0, files: [] } };

describe("the files that go back with it", () => {
	it("ticks the agent's own files, never one someone else may have changed, and sends what you pick", async () => {
		const rewindAgent = vi.fn(async (): Promise<Rewound> => ({ files: DONE }));
		const { agent, asked } = await ask({
			readRewind: async () => ({ ...PLAN, files: LISTS }),
			rewindAgent,
		});
		const all = await asked.findByRole("checkbox", { name: "Put 2 files back" });
		expect(all).toHaveAttribute("aria-checked", "true");
		expect(asked.getByText(/^MaxHQ first saves the files as they are now/)).toBeVisible();
		expect(
			asked.getByText("1 file that may hold someone else's work stays as it is.")
		).toBeVisible();
		expect(asked.getByText("1 file MaxHQ never saved stays as it is.")).toBeVisible();
		expect(asked.queryByText("The files stay as they are.")).toBeNull();

		fireEvent.click(asked.getByRole("button", { name: "Show files" }));
		expect(asked.getByRole("checkbox", { name: "Put src/meter.rs back" })).toHaveAttribute(
			"aria-checked",
			"true"
		);
		const readme = asked.getByRole("checkbox", { name: "Put README.md back" });
		expect(readme).toHaveAttribute("aria-checked", "false");
		expect(asked.getByText("changed since")).toBeVisible();
		expect(asked.getByText("by a command, or by you")).toBeVisible();
		expect(asked.getByText("looks like a secret")).toBeVisible();
		expect(asked.queryByRole("checkbox", { name: "Put .env.local back" })).toBeNull();

		fireEvent.click(asked.getByRole("checkbox", { name: "Put Cargo.lock back" }));
		fireEvent.click(readme);
		expect(asked.getByRole("checkbox", { name: "Put 2 files back" })).toBeVisible();
		expect(asked.getByText("1 file you unticked stays as it is.")).toBeVisible();
		fireEvent.click(asked.getByRole("button", { name: "Edit from here" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(rewindAgent).toHaveBeenCalledWith(agent.id, "t1", {
			list: "list-1",
			back: true,
			except: [1],
			also: [2],
		});
	});

	it("says the files stay when you untick them all, and still names the lists", async () => {
		const rewindAgent = vi.fn(async (): Promise<Rewound> => ({ files: null }));
		const { agent, asked } = await ask({
			readRewind: async () => ({ ...PLAN, files: LISTS }),
			rewindAgent,
		});
		fireEvent.click(await asked.findByRole("checkbox", { name: "Put 2 files back" }));
		expect(asked.getByText("The files stay as they are.")).toBeVisible();
		expect(asked.queryByText(/^MaxHQ first saves/)).toBeNull();
		fireEvent.click(asked.getByRole("button", { name: "Edit from here" }));
		await waitFor(() =>
			expect(rewindAgent).toHaveBeenCalledWith(agent.id, "t1", {
				list: "list-1",
				back: false,
				except: [],
				also: [],
			})
		);
	});

	it("says in one line why none can go back, with no tick", async () => {
		const { asked } = await ask({
			readRewind: async () => ({
				...PLAN,
				files: { kind: "stay", why: { kind: "under_way", what: "rebase" } },
			}),
		});
		expect(
			await asked.findByText(
				"The files stay as they are. A rebase is under way in the checkout."
			)
		).toBeVisible();
		expect(asked.queryByRole("checkbox")).toBeNull();
		expect(asked.queryByRole("button", { name: "Show files" })).toBeNull();
	});

	it("names the files that stayed once it went back, and then gives the composer the focus", async () => {
		const left = {
			count: 1,
			files: [{ path: "README.md", why: { kind: "changed" as const } }],
		};
		const { agent, asked } = await ask({
			readRewind: async () => ({ ...PLAN, files: LISTS }),
			rewindAgent: async () => ({ files: { ...DONE, put: 1, left } }),
		});
		fireEvent.click(await asked.findByRole("button", { name: "Edit from here" }));
		const told = await screen.findByRole("heading", { name: "Some files stayed as they were" });
		expect(told).toBeVisible();
		const dialog = within(screen.getByRole("dialog"));
		expect(dialog.getByText("The conversation went back, and 1 file with it.")).toBeVisible();
		expect(dialog.getByText("README.md")).toBeVisible();
		expect(dialog.getByText("changed at the last moment")).toBeVisible();
		expect(quoteInbox.take(agent.id)).toEqual([
			{ rewound: { ...PLAN, files: LISTS }, focus: true },
		]);
		fireEvent.click(dialog.getByRole("button", { name: "OK" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});
});

describe("the line where files went back", () => {
	const line = (files: RewoundFiles, over: object = {}) =>
		timelineItem({ ...wentBack("copy"), files, ...over } as ItemBody, {
			id: "line",
			started_at: 1,
		});

	it("says how many went back", async () => {
		show([line({ ...DONE, put: 6 })]);
		expect(
			await screen.findByText(/left the conversation\. 6 files went back\./)
		).toBeVisible();
	});

	it("says it's writing, and offers nothing meanwhile", async () => {
		show([line({ ...DONE, state: "writing", put: 1, waiting: 5 })]);
		expect(await screen.findByText(/Putting 6 files back\./)).toBeVisible();
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("offers to finish or undo when maxd stopped halfway", async () => {
		const finishRewind = vi.fn(async (): Promise<Rewound> => ({ files: { ...DONE, put: 6 } }));
		const { agent } = show([line({ ...DONE, state: "cut_short", put: 2, waiting: 4 })], {
			finishRewind,
		});
		expect(
			await screen.findByText(/MaxHQ stopped before the files were all back\. 4 still wait\./)
		).toBeVisible();
		expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
		fireEvent.click(screen.getByRole("button", { name: "Finish" }));
		await waitFor(() => expect(finishRewind).toHaveBeenCalledWith(agent.id));
	});

	it("says which files stayed after an undo because they changed since", async () => {
		const left = {
			count: 1,
			files: [{ path: "src/poll.rs", why: { kind: "changed" as const } }],
		};
		const undoRewind = vi.fn(async (): Promise<Rewound> => ({
			files: { ...DONE, put: 5, left },
		}));
		show([line({ ...DONE, put: 6 })], { undoRewind });
		fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
		const dialog = within(await screen.findByRole("dialog"));
		expect(dialog.getByText("The conversation is back, and 5 files with it.")).toBeVisible();
		expect(dialog.getByText("src/poll.rs")).toBeVisible();
		expect(dialog.getByText("changed since you went back")).toBeVisible();
	});
});

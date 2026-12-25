// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Every kind of card that waits on you, and the keys that reach one without
// being meant for it. None may answer. The keys you go to it for still do.
// So too for the card of an agent another one started, in that one's view.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { installBrowserFakes } from "@/composer/testing";
import { mockSource } from "@/data/mock-source";
import { PanePlan } from "@/header/dispatcher/plan";
import { focusOn, goTo, press, stopClock } from "@/test/keys";
import { ACCESS_QUESTION } from "@maxhq/shared/agent-access/access-card";
import { MOVE_QUESTION } from "@maxhq/shared/agent-access/move-card";
import { ALLOW_ONCE, DENY, REACH_QUESTION } from "@maxhq/shared/agent-access/reach-card";
import { RowProvider } from "@maxhq/shared/agent-view/context";
import { clearKept } from "@maxhq/shared/agent-view/kept";
import type {
	ActionAsk,
	AttentionAnswer,
	AttentionId,
	Consent,
	Delta,
	Entity,
	ItemBody,
	Plan,
	Question,
	TimelineItem,
} from "@maxhq/shared/bindings";
import type { ActionResult, DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { agent, attention, entities, NOW } from "@maxhq/shared/test/build";
import { timelineItem } from "@maxhq/shared/timeline/build";
import { createTimelineStore } from "@maxhq/shared/timeline/store";

import { ItemBodyView } from "../item-row";
import { StartedAsks } from "../started-asks";

type Approval = Extract<ItemBody, { kind: "approval" }>;

const approval = (over: Partial<Approval> = {}): ItemBody => ({
	kind: "approval",
	attention: "att-1",
	approval_kind: "command",
	title: "Run `pnpm add left-pad`",
	detail: "pnpm add left-pad",
	cwd: null,
	options: [
		{ id: "allow_once", label: "Allow once" },
		{ id: "allow_always", label: "Always allow pnpm" },
		{ id: "deny", label: "Deny" },
	],
	decided: null,
	...over,
});

const question = (over: Partial<Question> = {}): Question => ({
	id: "branch",
	header: null,
	text: "Which branch?",
	options: ["dev", "main"].map((label) => ({ label, description: null })),
	multi: false,
	other: true,
	secret: false,
	...over,
});

const asks = (...questions: Question[]): ItemBody => ({
	kind: "question",
	attention: "att-1",
	questions,
	answers: null,
});

const consent = (id: string, labels: readonly string[], over: Partial<Consent> = {}): ItemBody =>
	asks(
		question({
			id,
			options: labels.map((label) => ({ label, description: null })),
			other: false,
			consent: {
				title: "Change git hooks?",
				risk: "Git hooks run on your next commit, with your keys.",
				changes: [],
				facts: [],
				rows: [],
				remember: null,
				...over,
			},
		})
	);

const action = (over: Partial<ActionAsk> = {}): ItemBody => ({
	kind: "action",
	attention: "att-1",
	ask: {
		title: "Plug your iPhone into this Mac",
		why: "To install the build",
		need: "required",
		device: "dev-mac",
		device_name: "Mac",
		...over,
	},
	clock: { alerted_at: NOW },
});

const REACH = {
	caller: "Planner",
	agent: "agent-notes",
	target: "Release notes",
	act: "message",
	level: "control",
	mode: "full_access",
	device: "this Mac",
	elsewhere: false,
	read_last: null,
	message: null,
	picked: false,
	has: null,
} as const;

/** Each kind, with the keys that answer it once you go to it. */
const KINDS: Record<string, readonly [ItemBody, readonly string[]]> = {
	"an approval": [approval(), ["Enter"]],
	"an approval that says no first": [approval({ deny_first: true }), ["Enter"]],
	"an approval with only a lasting yes": [
		approval({
			options: [
				{ id: "allow_always", label: "Always allow pnpm" },
				{ id: "deny", label: "Deny" },
			],
		}),
		["1", "Enter"],
	],
	"a question": [asks(question()), ["1", "Enter"]],
	"a few questions": [
		asks(question(), question({ id: "checks", multi: true })),
		["2", "1", "Enter"],
	],
	"a consent": [consent("edit-kind", ["Allow", "Deny"]), ["1", "Enter"]],
	"an access request": [
		consent(ACCESS_QUESTION, ["Allow once", "Deny"], {
			access: {
				caller: "Mobile build",
				want: { type: "lease", kind: "ios_simulator" },
				device: "Mac",
				granted: true,
			},
		}),
		["1", "Enter"],
	],
	"a request to reach an agent": [
		consent(REACH_QUESTION, [ALLOW_ONCE, "Always let Planner control it", DENY], {
			reach: { ...REACH, named: { at: NOW, level: "read" } },
		}),
		["1", "Enter"],
	],
	"a request to reach an agent you never named": [
		consent(REACH_QUESTION, [DENY, ALLOW_ONCE], { reach: { ...REACH, named: null } }),
		["2", "Enter"],
	],
	"a move": [
		consent(MOVE_QUESTION, ["Approve", "Decline"], {
			moving: {
				agent: "Site search",
				itself: true,
				from: "Mac",
				to: "devbox",
				vendor: "claude",
				account: "Work",
				model: "Opus",
				place: "/work/app",
				mode: "auto",
				follow: 0,
				unsaved: false,
				room: null,
			} as unknown as Consent["moving"],
		}),
		["1", "Enter"],
	],
	"an action": [action(), ["Enter"]],
	"an optional action": [
		action({ need: "optional", fallback: "use the emulator", fallback_after_s: 600 } as never),
		["Enter"],
	],
};

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

let later: ReturnType<typeof stopClock>;
beforeAll(installBrowserFakes);
beforeEach(() => {
	later = stopClock();
});
afterEach(() => {
	vi.restoreAllMocks();
	clearKept();
});

const cards = () => [...document.querySelectorAll<HTMLElement>("[data-waiting-card]")];
const focused = () => document.activeElement as HTMLElement;
const composer = () => screen.getByRole("textbox", { name: "Message" });

/** Shows cards in a pane with a composer, as a conversation does. */
const show = (...bodies: ItemBody[]) => {
	const answer = vi.fn<(id: AttentionId, answer: AttentionAnswer) => Promise<ActionResult>>(
		async () => DONE
	);
	const actionLater = vi.fn(async () => DONE);
	const source = { ...mockSource({ now: () => NOW, tick: false }), actionLater };
	const items = bodies.map((body, i) =>
		timelineItem(body, { id: `item-${i}`, status: "waiting", started_at: NOW - 4000 })
	);
	const tree = (shown: readonly TimelineItem[]) => (
		<ServicesProvider source={source}>
			<FixedNow value={NOW}>
				<RowProvider
					value={{
						agent: "a1",
						vendor: "claude",
						timeline: createTimelineStore(),
						readOnly: false,
						remote: false,
						answer,
						subAgentsShown: false,
						toggleSubAgents: () => {},
					}}
				>
					<div data-agent-pane="a1">
						{shown.map((item) => (
							<div key={item.id} data-quote-item={item.id}>
								<ItemBodyView item={item} />
							</div>
						))}
						<textarea aria-label="Message" className="composer-editor" />
					</div>
				</RowProvider>
			</FixedNow>
		</ServicesProvider>
	);
	const view = render(tree(items));
	later(60_000);
	return {
		card: cards()[0]!,
		items,
		rerender: (next: readonly TimelineItem[]) => view.rerender(tree(next)),
		answered: () => answer.mock.calls.length + actionLater.mock.calls.length,
	};
};

const type = (text: string) => {
	for (const key of text) press(key);
};

describe.each(Object.entries(KINDS))("%s", (_, [body, keys]) => {
	it("leaves keys alone that come as it takes the focus", () => {
		const { card, answered } = show(body);
		focusOn(card);
		for (const key of ["Enter", "1", "2", "3", "Enter", "Escape", "Escape"]) press(key);
		expect(answered()).toBe(0);
		later();
		// Nor did they pick anything the next Return would send.
		expect(card.querySelector("[aria-checked='true']")).toBeNull();
	});

	it("leaves a held key alone, however long it's there", () => {
		const { card, answered } = show(body);
		goTo(card);
		later();
		for (const key of ["1", "2", "Enter", "Enter", "Escape"]) press(key, { repeat: true });
		expect(answered()).toBe(0);
	});

	it("isn't dismissed by an Esc pressed once too many", () => {
		const { card, answered } = show(body);
		focusOn(card);
		later();
		press("Escape");
		later();
		press("Escape");
		expect(answered()).toBe(0);
	});

	it("hands what you type on it to the composer, Return included", () => {
		const { card, answered } = show(body);
		focusOn(card);
		later();
		type("2 more, please");
		expect(composer()).toHaveFocus();
		press("Enter");
		expect(answered()).toBe(0);
	});

	it("answers at once when you went to it yourself", () => {
		const { card, answered } = show(body);
		goTo(card);
		for (const key of keys) press(key);
		expect(answered()).toBe(1);
	});

	it("answers a moment after it took the focus by itself", () => {
		const { card, answered } = show(body);
		focusOn(card);
		later();
		for (const key of keys) press(key);
		expect(answered()).toBe(1);
	});
});

const LEAD = agent({ id: "a1", control: "held" });

/** `base` with a1 and an agent it started, whose timeline holds `body`, open. */
const startedSource = (
	base: DataSource,
	body: ItemBody,
	more: readonly Entity[] = [],
	onSubscribe: (emit: (delta: Delta) => void) => void = () => {}
): DataSource => {
	const { kind } = body;
	return {
		...base,
		snapshot: async () => ({
			...(await base.snapshot()),
			seq: 1,
			entities: [
				...entities({
					agents: [
						LEAD,
						agent({
							id: "c1",
							title: "Child",
							control: "held",
							activity: { state: "needs_input", attention: "att-1" },
							origin: {
								permission: "perm",
								by: { kind: "agent", agent: "a1" },
								device: "dev-mac",
								level: 1,
							},
						}),
					],
					attention: [
						attention({
							id: "att-1",
							agent: "c1",
							kind: kind === "action" ? "action" : "question",
							action:
								kind === "action"
									? { item: "c1-1", ask: body.ask, clock: body.clock }
									: null,
						}),
					],
				}),
				...more,
			],
		}),
		subscribe: async (onDelta) => {
			onSubscribe(onDelta);
			return () => {};
		},
		openTimeline: async (_, onUpdate) => {
			const item = timelineItem(body, { id: "c1-1", agent: "c1", status: "waiting" });
			onUpdate({ type: "reset", seq: 1, items: [item], has_older: false }, false);
			return () => {};
		},
	};
};

/**
 * Shows a card of an agent that a1 started, in a1's view, with what a1
 * itself asks in the conversation, if anything.
 */
const showStarted = async (body: ItemBody, own?: TimelineItem) => {
	const answer = vi.fn<DataSource["answer"]>(async () => DONE);
	const actionLater = vi.fn(async () => DONE);
	const base = mockSource({ now: () => NOW, tick: false });
	const source = startedSource({ ...base, answer, actionLater }, body);
	const row = {
		agent: "a1",
		vendor: "claude" as const,
		timeline: createTimelineStore(),
		readOnly: false,
		remote: false,
		answer,
		subAgentsShown: false,
		toggleSubAgents: () => {},
	};
	const tree = (item: TimelineItem | undefined) => (
		<ServicesProvider source={source}>
			<FixedNow value={NOW}>
				<div data-agent-pane="a1">
					{item ? (
						<div data-quote-item={item.id}>
							<RowProvider value={row}>
								<ItemBodyView item={item} />
							</RowProvider>
						</div>
					) : null}
					<StartedAsks lead="a1" />
					<textarea aria-label="Message" className="composer-editor" />
				</div>
			</FixedNow>
		</ServicesProvider>
	);
	const view = render(tree(own));
	const child = await screen.findByRole("region", { name: "Waiting on you: Child" });
	await waitFor(() => expect(child.querySelector("[data-waiting-card]")).not.toBeNull());
	later(60_000);
	return {
		child,
		card: child.querySelector<HTMLElement>("[data-waiting-card]")!,
		rerender: (item: TimelineItem) => view.rerender(tree(item)),
		answered: () => answer.mock.calls.length + actionLater.mock.calls.length,
	};
};

describe.each(Object.entries(KINDS))("%s of an agent this one started", (_, [body, keys]) => {
	it("takes no key until you go to it, however long it's there", async () => {
		const { card, child, answered } = await showStarted(body);
		expect(child.contains(focused())).toBe(false);
		for (const at of [composer(), document.body]) {
			act(() => (at === document.body ? focused().blur() : at.focus()));
			for (const key of ["Enter", "1", "2", "Enter", "Escape", "Escape"]) press(key);
			later();
		}
		expect(answered()).toBe(0);
		expect(child.contains(focused())).toBe(false);

		goTo(card);
		for (const key of keys) press(key);
		expect(answered()).toBe(1);
	});
});

describe("the card of an agent this one started", () => {
	it("never gets the keys this one's own card hands on", async () => {
		const own = timelineItem(approval({ attention: "att-own" }), {
			id: "own",
			status: "waiting",
			started_at: NOW - 4000,
		});
		const { child, rerender, answered } = await showStarted(approval(), own);
		goTo(cards()[0]!);
		expect(child.contains(focused())).toBe(false);
		press("Enter");
		expect(answered()).toBe(1);
		rerender({
			...own,
			status: "completed",
			decided: { answer: { type: "option", id: "allow_once" }, by: null, at: NOW },
		} as TimelineItem);
		await waitFor(() => expect(composer()).toHaveFocus());
		later();
		press("Enter");
		expect(answered()).toBe(1);
	});

	it("hands your keys to the composer as you fold it away", async () => {
		const { child } = await showStarted(approval());
		const hide = within(child).getByRole("button", { name: "Hide until another agent asks" });
		focusOn(hide);
		press("Enter");
		await waitFor(() => expect(composer()).toHaveFocus());
	});
});

describe("a dispatcher's plan beside the card of an agent it started", () => {
	const PLAN: Plan = {
		id: 1,
		items: [
			{
				reason: "It's due",
				step: { type: "send_message", device: "dev-mac", agent: "c1", text: "Rebase" },
			},
		],
	};
	const dispatcher = (plan: Plan | null): Entity => ({
		entity: "dispatcher",
		device: "dev-mac",
		workspace: "w1",
		agent: "a1",
		plan,
	});

	it("comes first, and neither takes a key meant for the other", async () => {
		const base = mockSource({ now: () => NOW, tick: false });
		const confirmPlan = vi.spyOn(base, "confirmPlan");
		const dismissPlan = vi.spyOn(base, "dismissPlan");
		const answer = vi.spyOn(base, "answer");
		let emit: (delta: Delta) => void = () => {};
		const source = startedSource(base, approval(), [dispatcher(PLAN)], (on) => (emit = on));
		render(
			<ServicesProvider source={source}>
				<FixedNow value={NOW}>
					<div data-agent-pane="a1">
						<StartedAsks lead="a1" />
						<PanePlan agent={LEAD} />
						<textarea aria-label="Message" className="composer-editor" />
					</div>
				</FixedNow>
			</ServicesProvider>
		);
		const plan = await screen.findByRole("region", { name: "Plan" });
		expect(
			screen.getByText("Answer this agent first. Also waiting: Child")
		).toBeInTheDocument();
		expect(cards()).toHaveLength(0);
		later(60_000);
		focusOn(composer());
		for (const key of ["Enter", "1", "Escape"]) press(key);
		expect(confirmPlan).not.toHaveBeenCalled();
		expect(dismissPlan).not.toHaveBeenCalled();

		// Once it's gone the card shows, and the Return after Confirm isn't its own.
		focusOn(within(plan).getByRole("button", { name: "Confirm" }));
		act(() => emit({ seq: 2, changes: [{ op: "upsert", value: dispatcher(null) }] }));
		await waitFor(() => expect(cards()).toHaveLength(1));
		later(60_000);
		for (const key of ["Enter", "1", "Enter", "Escape"]) press(key);
		expect(cards()[0]!.contains(focused())).toBe(false);
		expect(answer).not.toHaveBeenCalled();
	});
});

describe("keys pressed in what a card opened", () => {
	it.each(["an access request", "a request to reach an agent"])(
		"never pick or send on %s behind its Time limit",
		async (kind) => {
			const { card, answered } = show(KINDS[kind]![0]);
			// A Time limit is offered once maxd takes one, as an option of its own.
			const time = within(card).queryByRole("button", { name: "Time limit" });
			if (!time) return expect(kind).not.toBe("an access request");
			goTo(card);
			fireEvent.click(time);
			const quick = await screen.findByRole("button", { name: "15 min" });
			await waitFor(() => expect(quick).toHaveFocus());
			for (const key of ["3", "0", "4", "Enter"]) press(key);
			expect(answered()).toBe(0);
			expect(card).not.toHaveFocus();
			expect(screen.getByRole("dialog", { name: "Time limit" })).toBeInTheDocument();
			expect(quick).toHaveAttribute("aria-pressed", "true");
		}
	);

	it("never answer an action behind its Later menu", async () => {
		const { card, answered } = show(KINDS["an action"]![0]);
		goTo(card);
		fireEvent.click(within(card).getByRole("button", { name: /^Later/ }));
		const menu = await screen.findByRole("menu");
		fireEvent.keyDown(menu, { key: "Escape" });
		expect(answered()).toBe(0);
	});
});

describe("what you typed on a card", () => {
	it("isn't dropped by Esc", () => {
		const { answered } = show(asks(question({ secret: true })));
		const own = screen.getByLabelText("Your own answer");
		fireEvent.pointerDown(own);
		focusOn(own);
		fireEvent.change(own, { target: { value: "release/2" } });
		press("Escape");
		expect(answered()).toBe(0);
		fireEvent.change(own, { target: { value: "" } });
		press("Escape");
		expect(answered()).toBe(1);
	});

	it("isn't an empty note that a second Return sends", () => {
		const { card, answered } = show(action());
		goTo(card);
		fireEvent.click(within(card).getByRole("button", { name: "Add a note" }));
		const note = within(card).getByRole("textbox");
		expect(note).toHaveFocus();
		press("Enter");
		expect(answered()).toBe(0);
		fireEvent.change(note, { target: { value: "It's the old phone." } });
		press("Enter");
		expect(answered()).toBe(1);
	});
});

describe("a card you answered", () => {
	const decided = (item: TimelineItem): TimelineItem =>
		({
			...item,
			status: "completed",
			decided: { answer: { type: "option", id: "allow_once" }, by: null, at: NOW },
		}) as TimelineItem;

	it("hands your keys to the composer", async () => {
		const { card, items, rerender } = show(approval());
		goTo(card);
		press("Enter");
		rerender(items.map(decided));
		await waitFor(() => expect(composer()).toHaveFocus());
	});

	it("does so from a button in it too, which turns off as it sends", async () => {
		const { card, items, rerender } = show(approval());
		fireEvent.pointerDown(card);
		const allow = within(card).getByRole("button", { name: /^Allow once/ });
		focusOn(allow);
		press("Enter");
		// jsdom keeps the focus on a button that turned off, which a browser drops.
		focusOn(card);
		act(() => focused().blur());
		rerender(items.map(decided));
		await waitFor(() => expect(composer()).toHaveFocus());
	});

	it("does so after its Time limit dialog too", async () => {
		const { card, items, rerender, answered } = show(KINDS["an access request"]![0]);
		goTo(card);
		fireEvent.click(within(card).getByRole("button", { name: "Time limit" }));
		const allow = await screen.findByRole("button", { name: "Allow for 1 h" });
		await waitFor(() => expect(screen.getByRole("dialog")).toContainElement(focused()));
		later();
		focusOn(allow);
		press("Enter");
		expect(answered()).toBe(1);
		rerender(
			items.map((item) => ({ ...item, status: "completed", answers: [] }) as TimelineItem)
		);
		await waitFor(() => expect(composer()).toHaveFocus());
	});

	it("hands them to the next one, which a second Return doesn't answer", async () => {
		const { card, items, rerender, answered } = show(
			approval(),
			approval({ attention: "att-2" })
		);
		goTo(card);
		press("Enter");
		expect(answered()).toBe(1);
		rerender([decided(items[0]!), items[1]!]);
		await waitFor(() => expect(cards()[0]).toHaveFocus());
		press("Enter");
		press("Escape");
		expect(answered()).toBe(1);
		later();
		press("Enter");
		expect(answered()).toBe(2);
	});

	it("leaves your keys where you are when you went elsewhere", async () => {
		const { items, rerender } = show(approval(), approval({ attention: "att-2" }));
		focusOn(composer());
		rerender([decided(items[0]!), items[1]!]);
		await new Promise((done) => setTimeout(done, 5));
		expect(composer()).toHaveFocus();
	});
});

// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
	type DeviceLink,
	EFFORT_SINCE,
	type Terminal,
	TERMINALS_SINCE,
} from "@maxhq/shared/bindings";
import type { BusySend } from "@maxhq/shared/composer/send";
import { DEFAULT_TYPING, writeTypingPrefs } from "@maxhq/shared/editor/typing";
import type { TerminalEntity } from "@maxhq/shared/terminal/select";
import { account, link } from "@maxhq/shared/test/build";
import { FOLD_SLACK } from "@maxhq/shared/ui/fold";

import {
	AGENT,
	DEVICE,
	findTextbox,
	heldAgent,
	installBrowserFakes,
	pillsIn,
	renderComposer,
	type,
} from "./testing";
import { TYPING_KEY } from "./typing-prefs";

// jsdom lays nothing out, so the row is as wide as the test makes the pane,
// and what it wants is a rough sum of what it shows: 7 pixels a letter, 16
// an icon or a control's padding, and 4 letters for a model name cut short.
let pane = 2000;

const isRow = (node: Element) => node.hasAttribute("data-footer-row");

const wanted = (row: Element): number => {
	let width = 12;
	const walk = (node: Node): void => {
		if (node instanceof Element) {
			if (node.classList.contains("sr-only")) return;
			if (node.tagName.toLowerCase() === "svg") {
				width += 16;
				return;
			}
			if (node.classList.contains("min-w-[4ch]")) {
				width += 4 * 7;
				return;
			}
			if (node.tagName === "BUTTON") width += 16;
		} else if (node.nodeType === Node.TEXT_NODE) {
			width += (node.textContent ?? "").length * 7;
		}
		node.childNodes.forEach(walk);
	};
	row.childNodes.forEach(walk);
	return width;
};

// The rows a ResizeObserver watches, each with the call that reports its size.
const watched = new Map<Element, { by: object; report: () => void }>();

class FakeObserver {
	constructor(private readonly report: ResizeObserverCallback) {}
	observe(target: Element) {
		if (!isRow(target)) return;
		watched.set(target, {
			by: this,
			report: () =>
				this.report(
					[{ target, contentRect: { width: pane } } as ResizeObserverEntry],
					this as unknown as ResizeObserver
				),
		});
	}
	unobserve() {}
	disconnect() {
		for (const [target, { by }] of watched) if (by === this) watched.delete(target);
	}
}

const resize = (width: number) =>
	act(() => {
		pane = width;
		for (const { report } of watched.values()) report();
	});

beforeAll(() => {
	installBrowserFakes();
	vi.stubGlobal("ResizeObserver", FakeObserver);
	Object.defineProperty(HTMLElement.prototype, "clientWidth", {
		configurable: true,
		get(this: HTMLElement) {
			return isRow(this) ? pane : 0;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
		configurable: true,
		get(this: HTMLElement) {
			return isRow(this) ? Math.max(pane, wanted(this)) : 0;
		},
	});
});

afterAll(() => {
	vi.unstubAllGlobals();
	Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
	Reflect.deleteProperty(HTMLElement.prototype, "scrollWidth");
});

afterEach(() => {
	cleanup();
	pane = 2000;
});

const row = (): HTMLElement => {
	const found = document.querySelector<HTMLElement>("[data-footer-row]");
	if (!found) throw new Error("No footer row");
	return found;
};

const button = (name: string | RegExp) => within(row()).getByRole("button", { name });

/** Narrows the pane to a pixel short of what the row wants. */
const narrow = () => resize(wanted(row()) - 1);

/** What opens a control's tooltip: the control, or a send button's wrapper. */
const triggerOf = (control: HTMLElement) => control.closest("[data-base-ui-tooltip-trigger]");

/** What a control's tooltip says, opened as focus opens it. */
const tipOf = async (control: HTMLElement): Promise<string> => {
	act(() => control.focus());
	await waitFor(() => expect(triggerOf(control)).toHaveAttribute("data-popup-open"));
	const open = document.querySelectorAll('[role="presentation"][data-open] > [data-open]');
	return [...open].at(-1)?.textContent ?? "";
};

const claude = account({
	id: "acc",
	plan: "max",
	models: [
		{
			id: "opus",
			label: "Opus 5.5",
			default: true,
			efforts: ["low", "medium", "high"],
			default_effort: "high",
		},
	],
});

/** A Claude agent that names its model by id, with an effort level and a permission mode. */
const renderClaude = () =>
	renderComposer({
		agent: heldAgent({
			vendor: "claude",
			account: "acc",
			model: "claude-opus-5-5",
			effort: "high",
		}),
		account: claude,
		links: [link({ id: "local", device: DEVICE, protocol: EFFORT_SINCE })],
	});

describe("the composer's footer", () => {
	it("shows everything where it fits, and the model by its name", async () => {
		renderClaude();
		await findTextbox();
		expect(button("Model: Opus 5.5")).toHaveTextContent("Opus 5.5");
		expect(button("Effort: High")).toHaveTextContent("High");
		expect(button("Permission mode: Ask first")).toHaveTextContent("Ask first");
		expect(button(/^Send/)).toHaveTextContent("Send⏎");
		expect(await tipOf(button("Model: Opus 5.5"))).toBe("Opus 5.5claude-opus-5-5");
	});

	it("folds a step at a time as the pane narrows, and stays on one line", async () => {
		renderClaude();
		await findTextbox();

		narrow();
		expect(button(/^Send/)).toHaveTextContent(/^Send$/);
		expect(button("Permission mode: Ask first")).toHaveTextContent("Ask first");

		narrow();
		expect(button("Permission mode: Ask first")).toHaveTextContent(/^$/);
		expect(button("Effort: High")).toHaveTextContent("High");

		narrow();
		expect(button("Effort: High")).toHaveTextContent(/^$/);
		const name = within(button("Model: Opus 5.5")).getByText("Opus 5.5");
		expect(name).not.toHaveClass("min-w-[4ch]");

		narrow();
		expect(within(button("Model: Opus 5.5")).getByText("Opus 5.5")).toHaveClass("min-w-[4ch]");
		expect(within(button("Send")).getByText("Send")).not.toHaveClass("sr-only");

		narrow();
		expect(within(button("Send")).getByText("Send")).toHaveClass("sr-only");

		// Folded all the way, it fits a narrow pane.
		resize(240);
		expect(row().scrollWidth).toBeLessThanOrEqual(row().clientWidth);
	});

	it("keeps the full text in every folded control's name and tooltip", async () => {
		pane = 200;
		renderClaude();
		// A disabled button takes no focus, so the message has words to send.
		type(await findTextbox(), "hi");
		expect(await tipOf(button("Permission mode: Ask first"))).toBe(
			"Permission mode: Ask first"
		);
		expect(await tipOf(button("Effort: High"))).toBe("Effort: High");
		expect(await tipOf(button("Model: Opus 5.5"))).toBe("Opus 5.5claude-opus-5-5");
		expect(await tipOf(button("Send"))).toBe("Send ⏎");
	});

	it("opens a disabled send button's tooltip on hover", async () => {
		pane = 200;
		renderClaude();
		await findTextbox();
		const send = button("Send");
		expect(send).toBeDisabled();
		const trigger = triggerOf(send);
		if (!(trigger instanceof HTMLElement)) throw new Error("No trigger");
		expect(trigger).not.toBe(send);
		fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
		fireEvent.mouseEnter(trigger);
		fireEvent.mouseMove(trigger);
		await waitFor(() => expect(trigger).toHaveAttribute("data-popup-open"), { timeout: 2000 });
	});

	it("unfolds only once the wider row fits with room to spare", async () => {
		renderClaude();
		await findTextbox();
		const whole = wanted(row());
		narrow();
		expect(button(/^Send/)).toHaveTextContent(/^Send$/);

		resize(whole + FOLD_SLACK - 1);
		expect(button(/^Send/)).toHaveTextContent(/^Send$/);
		resize(whole + FOLD_SLACK);
		expect(button(/^Send/)).toHaveTextContent("Send⏎");
	});

	it("folds the attachments' size first, then moves their count onto the paperclip", async () => {
		const { drop } = renderClaude();
		const textbox = await findTextbox();
		act(() => drop().onDrop(["/work/a.rs", "/work/b.rs"], { x: 0, y: 0 }));
		await waitFor(() => expect(pillsIn(textbox)).toHaveLength(2));
		const attach = button("Attach files");
		expect(within(row()).getByText(/^2 attachments, /)).not.toHaveClass("sr-only");

		narrow();
		expect(within(row()).getByText("2 attachments")).toBeInTheDocument();
		expect(within(row()).getByText(/^2 attachments, /)).toHaveClass("sr-only");
		expect(attach).toHaveTextContent(/^$/);

		narrow();
		expect(within(row()).queryByText("2 attachments")).not.toBeInTheDocument();
		expect(attach).toHaveTextContent("2");
		const summary = within(row()).getByText(/^2 attachments, /);
		expect(summary).toHaveClass("sr-only");
		expect(await tipOf(attach)).toBe(`${summary.textContent}Attach files or folders (Ctrl+U)`);
		// The key hints fold only after the attachments.
		expect(button(/^Send/)).toHaveTextContent("Send⏎");
	});

	it("folds the steer and queue buttons to their icons during a turn", async () => {
		pane = 200;
		renderComposer({ agent: heldAgent({ activity: { state: "busy" } }) });
		type(await findTextbox(), "hi");
		expect(within(button("Steer")).getByText("Steer")).toHaveClass("sr-only");
		expect(within(button("Queue")).getByText("Queue")).toHaveClass("sr-only");
		expect(await tipOf(button("Steer"))).toBe("Steer Ctrl+Enter");
		expect(await tipOf(button("Stop"))).toBe("Stop this turn Ctrl+.");
	});

	it.each<[BusySend, string, string]>([
		["queue", "SteerCtrl+Enter", "Queue⏎"],
		["steer", "QueueCtrl+Enter", "Steer⏎"],
	])(
		"puts the %s pick last with Enter during a turn, and the other before it",
		async (pick, other, enter) => {
			localStorage.setItem(
				TYPING_KEY,
				writeTypingPrefs({ ...DEFAULT_TYPING, busySend: pick })
			);
			renderComposer({ agent: heldAgent({ activity: { state: "busy" } }) });
			type(await findTextbox(), "hi");
			const sends = within(row())
				.getAllByRole("button")
				.filter((b) => /^(Steer|Queue)/.test(b.textContent ?? ""));
			expect(sends.map((b) => b.textContent)).toEqual([other, enter]);
			// The row's hint is for a waiting prompt, so the buttons carry the keys.
			expect(row()).not.toHaveTextContent("to queue");
		}
	);

	it("keeps a waiting prompt's keys and hint with Steer picked", async () => {
		localStorage.setItem(
			TYPING_KEY,
			writeTypingPrefs({ ...DEFAULT_TYPING, busySend: "steer" })
		);
		renderComposer({
			agent: heldAgent({ activity: { state: "needs_input", attention: "att-1" } }),
		});
		type(await findTextbox(), "hi");
		expect(row()).toHaveTextContent("⏎ to queue, Ctrl+Enter to send now");
		expect(button("Send now")).toBeInTheDocument();
		expect(within(row()).queryByRole("button", { name: /^Steer/ })).not.toBeInTheDocument();
	});

	it("says what Send now does while a prompt waits, folded or not", async () => {
		const prompted = heldAgent({ activity: { state: "needs_input", attention: "att-1" } });
		renderComposer({ agent: prompted });
		type(await findTextbox(), "hi");
		expect(row()).toHaveTextContent("⏎ to queue, Ctrl+Enter to send now");
		expect(button("Send now")).toHaveTextContent(/^Send now$/);
		expect(await tipOf(button("Send now"))).toBe("Skips what's waiting and sends this now");
		cleanup();

		pane = 200;
		renderComposer({ agent: prompted });
		type(await findTextbox(), "hi");
		expect(within(button("Send now")).getByText("Send now")).toHaveClass("sr-only");
		expect(await tipOf(button("Send now"))).toBe(
			"Send now Ctrl+EnterSkips what's waiting and sends this now"
		);
	});

	it("folds a local agent's speed line to its writing speed after the key hints", async () => {
		renderComposer({
			agent: heldAgent({
				account: "local",
				model: "qwen",
				activity: { state: "done_unread" },
				local: {
					prompt_per_second: 1_180,
					decode_per_second: 74,
					context_used: 31_200,
					context_size: 65_536,
				},
			}),
			account: account({ id: "local", login: "model_server", model_server: "srv" }),
		});
		await findTextbox();
		const speed = () => row().querySelector<HTMLElement>("[data-local-speed]")!;
		const shown = () => speed().querySelector("[aria-hidden]");
		expect(shown()).toHaveTextContent(/^1,180 \/ 74 tok\/s · 31k of 66k$/);

		narrow();
		expect(button(/^Send/)).toHaveTextContent(/^Send$/);
		expect(shown()).toHaveTextContent(/^1,180 \/ 74 tok\/s/);

		narrow();
		expect(shown()).toHaveTextContent(/^74 tok\/s$/);
		expect(button("Permission mode: Ask first")).toHaveTextContent("Ask first");
		// Its name still says all of it.
		expect(within(speed()).getByText(/^Last turn: Reads the prompt at 1,180/)).toHaveClass(
			"sr-only"
		);
	});
});

describe("the terminal button", () => {
	const WITH_TERMINALS = { transfers: true, tunnels: true, workspaces: true, terminals: true };
	const EXITED = { state: "exited", code: 0, signal: null } as const;

	/** One of the agent's drawer tabs, a shell at its prompt unless `over` says otherwise. */
	const tab = (id: string, over: Partial<Terminal> = {}): TerminalEntity => ({
		entity: "terminal",
		id,
		agent: AGENT,
		device: DEVICE,
		kind: { type: "shell" },
		moved: false,
		title: "zsh",
		cwd: "~/code/example-app",
		status: { state: "running" },
		busy: false,
		password_prompt: false,
		started_at: 1,
		cols: 100,
		rows: 24,
		...over,
	});

	/** The composer of an agent whose device has terminals, with these tabs. */
	const renderTabs = (tabs: TerminalEntity[], over: Partial<DeviceLink> = {}) =>
		renderComposer({
			links: [
				link({
					id: "local",
					device: DEVICE,
					protocol: TERMINALS_SINCE,
					capabilities: WITH_TERMINALS,
					...over,
				}),
			],
			more: tabs,
		});

	const terminal = () => button(/^Terminal/);
	const dot = () => terminal().querySelector("[data-running-dot]");
	const noTerminal = () =>
		expect(within(row()).queryByRole("button", { name: /^Terminal/ })).toBeNull();

	it("sits right after the paperclip, its icon alone while no tab runs a command", async () => {
		renderTabs([tab("t1"), tab("t2", { busy: true, title: "make", status: EXITED })]);
		await findTextbox();
		const [attach, next] = within(row()).getAllByRole("button");
		expect(attach).toHaveAccessibleName("Attach files");
		expect(next).toBe(terminal());
		expect(terminal()).toHaveAccessibleName("Terminal");
		expect(terminal()).toHaveTextContent(/^$/);
		expect(terminal()).toHaveAttribute("aria-pressed", "false");
		expect(dot()).toBeNull();
		expect(await tipOf(terminal())).toBe("Terminal Ctrl+`");
	});

	it("shows a green dot and the command a tab runs", async () => {
		renderTabs([tab("t1", { busy: true, title: "npm run dev" })]);
		await findTextbox();
		expect(terminal()).toHaveAccessibleName("Terminal, npm run dev running");
		expect(terminal()).toHaveTextContent(/^npm run dev$/);
		expect(dot()).not.toBeNull();
		expect(await tipOf(terminal())).toBe("Terminal, npm run dev running Ctrl+`");
	});

	it("cuts a long command short, and counts the other tabs that run one", async () => {
		renderTabs([
			tab("t1"),
			tab("t2", { busy: true, title: "pnpm --filter ./apps/desktop dev", started_at: 2 }),
			tab("t3", { busy: true, title: "cargo watch", started_at: 3 }),
		]);
		await findTextbox();
		expect(terminal()).toHaveAccessibleName(
			"Terminal, pnpm --filter ./apps/desktop dev and 1 more running"
		);
		expect(terminal()).toHaveTextContent(/^pnpm --filter \.\/a… \+1$/);
		expect(await tipOf(terminal())).toBe(
			"Terminal, pnpm --filter ./apps/desktop dev and 1 more running Ctrl+`"
		);
	});

	it("shows a lock and Password while a tab asks for one, before what runs", async () => {
		renderTabs([
			tab("t1", { busy: true, title: "npm run dev" }),
			tab("t2", { busy: true, title: "sudo true", password_prompt: true, started_at: 2 }),
		]);
		await findTextbox();
		expect(terminal()).toHaveAccessibleName("Terminal asks for a password");
		expect(terminal()).toHaveTextContent(/^Password$/);
		expect(dot()).toBeNull();
		expect(await tipOf(terminal())).toBe("Terminal asks for a password Ctrl+`");
	});

	it("keeps only the dot in a narrow pane, once the key hints fold", async () => {
		renderTabs([tab("t1", { busy: true, title: "npm run dev" })]);
		await findTextbox();

		narrow();
		expect(button(/^Send/)).toHaveTextContent(/^Send$/);
		expect(terminal()).toHaveTextContent(/^npm run dev$/);

		narrow();
		expect(terminal()).toHaveTextContent(/^$/);
		expect(dot()).not.toBeNull();
		expect(button("Permission mode: Ask first")).toHaveTextContent("Ask first");
		// Its name and its tooltip still say all of it.
		expect(terminal()).toHaveAccessibleName("Terminal, npm run dev running");
		expect(await tipOf(terminal())).toBe("Terminal, npm run dev running Ctrl+`");
	});

	it("keeps only the lock in a narrow pane", async () => {
		pane = 200;
		renderTabs([tab("t1", { busy: true, title: "sudo true", password_prompt: true })]);
		await findTextbox();
		expect(terminal()).toHaveTextContent(/^$/);
		expect(terminal()).toHaveAccessibleName("Terminal asks for a password");
	});

	it("isn't there where the device's terminals can't open", async () => {
		const running = [tab("t1", { busy: true, title: "npm run dev" })];
		renderTabs(running, { capabilities: { transfers: true, tunnels: true, workspaces: true } });
		await findTextbox();
		noTerminal();
		cleanup();

		renderTabs(running, { protocol: TERMINALS_SINCE - 1 });
		await findTextbox();
		noTerminal();
		cleanup();

		renderComposer({ more: running });
		await findTextbox();
		noTerminal();
	});
});

// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where the keys go when a shortcut moves to another pane. Enter on a card
// that waits on you allows its request, and Enter in the card's reason
// field turned it down, so a pane move that landed in the field answered
// the opposite of what the button beside it said.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { DockviewApi } from "dockview-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import type { Services } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { paneId } from "@/layout/pane-id";
import { panesOf } from "@/layout/panes";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";
import { focusOn, stopClock } from "@/test/keys";

import { focusActivePane, paneOf } from "./pane-focus";

const renderApp = () => {
	const ui = createUiStore();
	const source = mockSource({ now: () => NOW, tick: false });
	const answer = vi.spyOn(source, "answer");
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={ui} />
		</FixedNow>
	);
	return { ui, answer };
};

const row = (name: RegExp) =>
	within(screen.getByRole("navigation", { name: "Agents" })).findByRole("option", { name });

/** A key pressed with Command, in whatever has focus. */
const press = (code: string, key: string, mods: { shiftKey?: boolean } = {}) =>
	act(() => {
		fireEvent.keyDown(document.activeElement ?? document.body, {
			code,
			key,
			metaKey: true,
			...mods,
		});
	});

const composer = (title: string) => screen.findByRole("textbox", { name: `Message ${title}` });

let later: ReturnType<typeof stopClock>;

beforeEach(() => {
	later = stopClock();
	vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"
	);
	// Sizes, so the conversation draws its rows.
	vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(8000);
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("moving to a pane that waits on you", () => {
	/** Every way a shortcut lands on Release checklist, which waits on a permission. */
	const ways: readonly [string, () => void][] = [
		["its number", () => press("Digit1", "1")],
		["the tab before", () => press("BracketLeft", "{", { shiftKey: true })],
		[
			"a split",
			() => {
				press("Digit1", "1");
				press("KeyD", "d");
			},
		],
		["closing the tab beside it", () => press("KeyW", "W", { shiftKey: true })],
	];

	it.each(ways)(
		"lands on the approval by %s, and an empty reason answers nothing",
		async (_, go) => {
			const { ui, answer } = renderApp();
			fireEvent.click(await row(/Release checklist/));
			fireEvent.click(await row(/Prepare the launch/));
			const left = await composer("Prepare the launch");
			act(() => left.focus());

			go();
			expect(ui.getState().selectedAgent).toBe("agent-release");
			// Prepare the launch shows the approval of an agent it started, which
			// must not take the keys.
			await waitFor(() => expect(paneOf("agent-release")).toBeDefined());
			const pane = within(paneOf("agent-release")!);
			const card = await pane.findByRole("region", { name: "Permission request" });
			await waitFor(() => expect(card).toHaveFocus());

			const reason = within(card).getByRole("textbox", { name: "Reason for denying" });
			fireEvent.keyDown(reason, { key: "Enter" });
			// Nor does a Return pressed along with the move, which you didn't aim at it.
			later();
			focusOn(reason);
			act(() => reason.blur());
			focusOn(card);
			fireEvent.keyDown(card, { key: "Enter" });
			expect(answer).not.toHaveBeenCalled();
			later();
			fireEvent.keyDown(card, { key: "Enter" });
			expect(answer.mock.calls[0]?.[1]).toMatchObject({ type: "option" });
		}
	);

	it("answers at once after ⌘J, which goes to the card on purpose", async () => {
		const { answer } = renderApp();
		// The one that waits next after this is Release checklist.
		fireEvent.click(await row(/Tag the release/));
		const left = await composer("Tag the release");
		act(() => left.focus());
		press("KeyJ", "j");
		const card = await screen.findByRole("region", { name: "Permission request" });
		await waitFor(() => expect(card).toHaveFocus());
		fireEvent.keyDown(card, { key: "Enter" });
		expect(answer).toHaveBeenCalledOnce();
	});

	it("lands on a question, not in its box for your own answer", async () => {
		renderApp();
		fireEvent.click(await row(/Subtitle sync drift/));
		fireEvent.click(await row(/Prepare the launch/));
		press("Digit1", "1");
		const card = await screen.findByRole("region", { name: /^Questions?$/ });
		await waitFor(() => expect(card).toHaveFocus());
	});

	it("carries on in the composer of a pane that waits on nothing", async () => {
		renderApp();
		fireEvent.click(await row(/Prepare the launch/));
		fireEvent.click(await row(/Release checklist/));
		press("Digit1", "1");
		const box = await composer("Prepare the launch");
		await waitFor(() => expect(box).toHaveFocus());
	});
});

describe("what a pane hands your keys to", () => {
	const box = (id: string) =>
		`<div class="composer-editor" contenteditable="true" tabindex="0" id="${id}"></div>`;
	const answerField = `<div class="answer-field">${box("answer")}</div>`;
	const card = (id: string) =>
		`<section tabindex="-1" data-waiting-card id="${id}">${answerField}</section>`;

	/** Moves to a window whose active pane holds `html`, and says what has focus. */
	const landsOn = (html: string, id = "agent-1"): string | undefined => {
		vi.useFakeTimers();
		const group = document.createElement("div");
		group.innerHTML = `<div class="dv-content-container" tabindex="-1" id="pane">${html}</div>`;
		document.body.append(group);
		const services = {} as Services;
		vi.spyOn(panesOf(services), "api").mockReturnValue({
			activeGroup: { element: group, activePanel: { id } },
		} as unknown as DockviewApi);
		focusActivePane(services);
		vi.runAllTimers();
		const at = document.activeElement?.id;
		group.remove();
		vi.useRealTimers();
		return at;
	};

	it("picks the composer, past every answer field", () => {
		expect(landsOn(`${answerField}${box("composer")}`)).toBe("composer");
	});

	it("picks a card over the composer, such as another device's move or the ask before a send", () => {
		expect(landsOn(`${card("move")}${box("composer")}`)).toBe("move");
		expect(landsOn(`${box("composer")}${card("control")}`)).toBe("control");
	});

	it("leaves a card in the conversation to the list, which scrolls to it", () => {
		const row = `<div data-quote-item="i1">${card("approval")}</div>`;
		expect(landsOn(`${row}${box("composer")}`)).toBe("composer");
	});

	it("leaves the card of an agent it started to you, so Return can't answer it", () => {
		const asks = `<div data-started-asks>${card("child")}</div>`;
		expect(landsOn(`${asks}${box("composer")}`)).toBe("composer");
		expect(landsOn(`${asks}${card("move")}${box("composer")}`)).toBe("move");
	});

	it("types into a terminal only in its own pane, not in a command's card", () => {
		const terminal = '<textarea class="xterm-helper-textarea" id="terminal"></textarea>';
		const own = paneId({ kind: "terminal", agent: "agent-1", terminal: "term-1" });
		expect(landsOn(terminal, own)).toBe("terminal");
		const changes = paneId({ kind: "changes", agent: "agent-1" });
		expect(landsOn(terminal, changes)).toBe("pane");
	});

	it("picks a note's text, and the pane itself when there's nowhere to type", () => {
		expect(landsOn('<div contenteditable="true" tabindex="0" id="note"></div>')).toBe("note");
		expect(landsOn(answerField)).toBe("pane");
	});
});

// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { clearKept } from "@maxhq/shared/agent-view/kept";
import {
	DEFAULT_TYPING,
	readTypingPrefs,
	type TypingPrefs,
	writeTypingPrefs,
} from "@maxhq/shared/editor/typing";
import { forgetSuggestions, type RunModel } from "@maxhq/shared/suggest/suggester";
import { timelineItem } from "@maxhq/shared/timeline/build";

import type { ModelState } from "@maxhq/shared/bindings";
import {
	AGENT,
	fakeNative,
	findTextbox,
	heldAgent,
	installBrowserFakes,
	renderComposer,
	sentMessage,
	textIn,
	type,
} from "./testing";
import { READ_MS } from "./ghost";
import { TYPING_KEY } from "./typing-prefs";

beforeAll(installBrowserFakes);

const speech = vi.hoisted(() => ({ on: false }));
vi.mock("@/native/speech", async (original) => {
	const real = await original<typeof import("@/native/speech")>();
	const { NO_SPEECH } = real;
	const on = { ...NO_SPEECH, supported: true, prefs: { ...NO_SPEECH.prefs, on: true } };
	return {
		...real,
		speechState: async () => (speech.on ? on : NO_SPEECH),
		speechHost: {
			start: async () => "listening",
			finish: async () => undefined,
			cancel: async () => undefined,
		},
	};
});

const REPLY = "All tests pass. Should I push the work to the dev branch?";
const ANSWER = "yes, push the work to the dev branch";

const said = (text: string, ordinal = 3) =>
	timelineItem(
		{ kind: "assistant_message", text, streaming: false },
		{ id: `r${ordinal}`, agent: AGENT, ordinal }
	);

/** A composer for an agent that said `reply`, with a model that writes `answer`. */
const open = async ({
	reply = REPLY,
	answer = ANSWER,
	supported = true,
	state = "ready" as ModelState,
	prefs = { suggestReplies: "on" } as Partial<TypingPrefs>,
	agent = heldAgent(),
} = {}) => {
	localStorage.setItem(TYPING_KEY, writeTypingPrefs({ ...DEFAULT_TYPING, ...prefs }));
	const run = vi.fn<RunModel>(() => ({ answer: Promise.resolve(answer), stop: () => {} }));
	const fake = fakeNative();
	const model = {
		supported: vi.fn(async () => supported),
		state: vi.fn(async () => state),
		openSettings: vi.fn(async () => {}),
		run,
		draft: run,
	};
	const native = { ...fake, native: { ...fake.native, model } };
	const composer = renderComposer({
		agent,
		native,
		sent: [sentMessage("m1", "Fix the login", 2), said(reply)],
	});
	const textbox = await findTextbox();
	await act(async () => {});
	return { ...composer, textbox, run, model };
};

/** Lets the time pass that you'd need to read a suggestion. Only the clock is a fake. */
const read = (ms = READ_MS) => vi.setSystemTime(Date.now() + ms);

const ghost = (textbox: HTMLElement) =>
	textbox.querySelector(".composer-suggestion")?.firstChild?.textContent ?? null;

/** Presses a key in the box. True when the composer left it alone. */
const press = (textbox: HTMLElement, key: string) => fireEvent.keyDown(textbox, { key });

describe("a suggested reply in the composer", () => {
	beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
	afterEach(() => {
		vi.useRealTimers();
		forgetSuggestions();
		clearKept();
		localStorage.clear();
	});

	it("shows after the caret and goes in with Tab, without being sent", async () => {
		const { textbox, source } = await open();
		expect(ghost(textbox)).toBe(ANSWER);
		expect(textIn(textbox)).toBe("");
		expect(screen.getByText(`Suggested reply: ${ANSWER}. Press Tab to use it.`)).toBeTruthy();

		read();
		expect(press(textbox, "Tab")).toBe(false);
		expect(textIn(textbox)).toBe(ANSWER);
		expect(ghost(textbox)).toBeNull();
		expect(source.sendInput).not.toHaveBeenCalled();
	});

	it("isn't taken by a Tab that was on its way as it appeared", async () => {
		const { textbox } = await open();
		read(READ_MS - 1);
		// The box leaves the key alone, so it moves the focus on.
		expect(press(textbox, "Tab")).toBe(true);
		expect(press(textbox, "ArrowRight")).toBe(true);
		expect(textIn(textbox)).toBe("");
		read(1);
		expect(press(textbox, "Tab")).toBe(false);
		expect(textIn(textbox)).toBe(ANSWER);
	});

	it("doesn't start that wait again as you type along", async () => {
		const { textbox } = await open();
		read();
		await type(textbox, "yes, ");
		await waitFor(() => expect(ghost(textbox)).toBe("push the work to the dev branch"));
		expect(press(textbox, "Tab")).toBe(false);
		expect(textIn(textbox)).toBe(ANSWER);
	});

	it("takes a word at a time with the right arrow", async () => {
		const { textbox } = await open();
		read();
		press(textbox, "ArrowRight");
		expect(textIn(textbox)).toBe("yes,");
		press(textbox, "ArrowRight");
		expect(textIn(textbox)).toBe("yes, push");
		expect(ghost(textbox)).toBe(" the work to the dev branch");
	});

	it("keeps the rest as you type along, and leaves once you type something else", async () => {
		const { textbox, run } = await open();
		await type(textbox, "Yes, pu");
		await waitFor(() => expect(ghost(textbox)).toBe("sh the work to the dev branch"));
		expect(
			screen.getByText(/^Suggested reply: yes, push the work to the dev branch\./)
		).toBeTruthy();
		await type(textbox, "t it off");
		expect(ghost(textbox)).toBeNull();
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("hides with Escape, and Tab leaves the box again", async () => {
		const { textbox } = await open();
		expect(press(textbox, "Escape")).toBe(false);
		await waitFor(() => expect(ghost(textbox)).toBeNull());
		expect(press(textbox, "Tab")).toBe(true);
		expect(textIn(textbox)).toBe("");
	});

	it("leaves Enter to the message, so an empty box sends nothing", async () => {
		const { textbox, source } = await open();
		press(textbox, "Enter");
		expect(source.sendInput).not.toHaveBeenCalled();
		expect(textIn(textbox)).toBe("");
	});

	it("steps aside while you dictate", async () => {
		speech.on = true;
		document.elementFromPoint = () => document.querySelector('[aria-pressed="true"]');
		const { textbox } = await open();
		expect(ghost(textbox)).toBe(ANSWER);
		fireEvent.click(await screen.findByRole("button", { name: "Dictate" }), { detail: 0 });
		await waitFor(() => expect(ghost(textbox)).toBeNull());
		expect(press(textbox, "Tab")).toBe(true);
		// Escape cancels the recording, and isn't the suggestion's.
		press(textbox, "Escape");
		await waitFor(() => expect(ghost(textbox)).toBe(ANSWER));
		speech.on = false;
	});

	it("shows nothing while the agent works", async () => {
		const busy = await open({
			agent: heldAgent({ activity: { state: "busy", since: 1 } as never }),
		});
		expect(busy.run).not.toHaveBeenCalled();
		expect(ghost(busy.textbox)).toBeNull();
	});

	it("offers itself once an agent asks something, and stays away after Not now", async () => {
		const { textbox, model } = await open({ prefs: {} });
		fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
		expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
		expect(ghost(textbox)).toBeNull();
		// Nothing loaded the model to make the offer.
		expect(model.state).not.toHaveBeenCalled();
		expect(model.run).not.toHaveBeenCalled();
	});

	it("starts at once when you turn it on", async () => {
		const { textbox } = await open({ prefs: {} });
		fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
		await waitFor(() => expect(ghost(textbox)).toBe(ANSWER));
	});

	it("says when Apple Intelligence is off, and opens the page that turns it on", async () => {
		const { model } = await open({ prefs: {}, state: "off" });
		fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
		expect(await screen.findByText(/^The model comes with Apple Intelligence/)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Open System Settings" }));
		expect(model.openSettings).toHaveBeenCalledTimes(1);
		await waitFor(() => expect(screen.queryByRole("button", { name: "Not now" })).toBeNull());
		expect(readTypingPrefs(localStorage.getItem(TYPING_KEY)).suggestReplies).toBe("on");
	});

	it("says when macOS still downloads the model, and stays on", async () => {
		await open({ prefs: {}, state: "preparing" });
		fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
		expect(await screen.findByText(/^macOS is still downloading its model/)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "OK" }));
		expect(readTypingPrefs(localStorage.getItem(TYPING_KEY)).suggestReplies).toBe("on");
	});

	it.each([
		["the agent asked nothing", { reply: "Done. It's all pushed." }],
		["this Mac can't have a model", { supported: false }],
	])("offers nothing when %s", async (_why, given) => {
		const { model } = await open({ prefs: {}, ...given });
		expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
		expect(model.state).not.toHaveBeenCalled();
	});

	it("does nothing at all while it's off", async () => {
		const { textbox, model } = await open({ prefs: { suggestReplies: "off" } });
		await type(textbox, "yes");
		expect(ghost(textbox)).toBeNull();
		expect(model.supported).not.toHaveBeenCalled();
		expect(model.state).not.toHaveBeenCalled();
		expect(model.run).not.toHaveBeenCalled();
	});
});

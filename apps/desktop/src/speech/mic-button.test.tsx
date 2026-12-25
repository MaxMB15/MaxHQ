// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { DictationTarget } from "@maxhq/shared/speech/dictation";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_SPEECH } from "@/native/speech";

import { DICTATES } from "./keys";
import { MicButton } from "./mic-button";
import { PlainBox } from "./plain-box";
import { fakeHost, renderSpeech, settle, sight, SPEECH_ON } from "./testing";

const host = vi.hoisted(() => ({ current: null as ReturnType<typeof fakeHost> | null }));
vi.mock("@/native/speech", async (original) => ({
	...(await original<typeof import("@/native/speech")>()),
	speechHost: {
		start: (...args: Parameters<ReturnType<typeof fakeHost>["start"]>) =>
			host.current!.start(...args),
		finish: () => host.current!.finish(),
		cancel: () => host.current!.cancel(),
	},
}));

const setUp = async (state = SPEECH_ON) => {
	const fake = fakeHost();
	host.current = fake;
	const land = vi.fn();
	const target: DictationTarget = { around: () => ["", ""], names: () => [], land };
	const view = await renderSpeech(
		<>
			<div {...DICTATES}>
				<input aria-label="First" />
				<MicButton target={target} />
			</div>
			<input aria-label="Elsewhere" />
		</>,
		state
	);
	return { ...view, land, host: fake };
};

afterEach(() => {
	vi.useRealTimers();
	sight.clear = true;
});

const button = (name: string) => screen.getByRole("button", { name });
const KEY = { key: "l", code: "KeyL", metaKey: true, shiftKey: true };

describe("the microphone button", () => {
	it("isn't there where the app can't dictate, or once you turned it off", async () => {
		const { unmount } = await setUp({ ...SPEECH_ON, supported: false });
		expect(screen.queryByRole("button")).toBeNull();
		unmount();
		await setUp({ ...SPEECH_ON, prefs: NO_SPEECH.prefs });
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("starts with a click, stops with the next, and lands the words", async () => {
		const { land, host } = await setUp();
		fireEvent.pointerDown(button("Dictate"), { button: 0 });
		fireEvent.pointerUp(button("Stop dictating"));
		await settle();
		expect(button("Stop dictating").getAttribute("aria-pressed")).toBe("true");
		fireEvent.pointerDown(button("Stop dictating"), { button: 0 });
		expect(host.finish).toHaveBeenCalledOnce();
		expect(button("Finishing")).toBeTruthy();
		host.tell({ kind: "done", text: "Fix the bar." });
		expect(land).toHaveBeenCalledWith("Fix the bar.", true);
		expect(button("Dictate")).toBeTruthy();
	});

	it("marks its box as in use, so nothing folds it away meanwhile", async () => {
		const { host } = await setUp();
		expect(button("Dictate").hasAttribute("data-dictating")).toBe(false);
		fireEvent.click(button("Dictate"), { detail: 0 });
		await settle();
		expect(button("Stop dictating").hasAttribute("data-dictating")).toBe(true);
		fireEvent.click(button("Stop dictating"), { detail: 0 });
		expect(button("Finishing").hasAttribute("data-dictating")).toBe(true);
		host.tell({ kind: "done", text: "" });
		expect(button("Dictate").hasAttribute("data-dictating")).toBe(false);
	});

	it("works from the keyboard, and never takes the caret with a press", async () => {
		const { host } = await setUp();
		expect(fireEvent.mouseDown(button("Dictate"))).toBe(false);
		fireEvent.click(button("Dictate"), { detail: 0 });
		await settle();
		expect(button("Stop dictating")).toBeTruthy();
		expect(host.start).toHaveBeenCalledOnce();
	});

	it("asks for a model, or says that the system keeps the microphone off", async () => {
		const { host, speech } = await setUp();
		host.start.mockResolvedValueOnce("needs_model");
		fireEvent.click(button("Dictate"), { detail: 0 });
		await settle();
		expect(speech.window.getState().choosing).toBe(true);
		host.start.mockResolvedValueOnce("no_access");
		fireEvent.click(button("Dictate"), { detail: 0 });
		await settle();
		expect(speech.window.getState().refused).toBe(true);
	});

	it("stops listening once you can't see it, and says so", async () => {
		vi.useFakeTimers();
		const { host, land, speech } = await setUp();
		fireEvent.click(button("Dictate"), { detail: 0 });
		await settle();
		act(() => vi.advanceTimersByTime(5000));
		expect(host.finish).not.toHaveBeenCalled();
		sight.clear = false;
		act(() => vi.advanceTimersByTime(500));
		expect(host.finish).not.toHaveBeenCalled();
		act(() => vi.advanceTimersByTime(500));
		expect(host.finish).toHaveBeenCalledOnce();
		expect(speech.dictation.view.getState().stopped).toBe("out_of_sight");
		host.tell({ kind: "done", text: "Fix it." });
		expect(land).toHaveBeenCalledWith("Fix it.", false);
	});

	it("takes its recording along when its box goes away", async () => {
		const { unmount, land, host } = await setUp();
		fireEvent.click(button("Dictate"), { detail: 0 });
		await settle();
		unmount();
		expect(host.cancel).toHaveBeenCalledOnce();
		host.tell({ kind: "done", text: "Late." });
		expect(land).not.toHaveBeenCalled();
	});
});

describe("the key that dictates", () => {
	beforeEach(() => {
		vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"
		);
	});
	afterEach(() => vi.restoreAllMocks());

	it("talks into the box you're in: once to start, again to stop", async () => {
		const { host } = await setUp();
		screen.getByLabelText("First").focus();
		fireEvent.keyDown(document.activeElement!, KEY);
		fireEvent.keyUp(document.activeElement!, { key: "Meta", code: "MetaLeft" });
		await settle();
		expect(button("Stop dictating")).toBeTruthy();
		fireEvent.keyDown(document.activeElement!, KEY);
		expect(host.finish).toHaveBeenCalledOnce();
	});

	it("records while you hold it, though macOS only tells of Command let go", async () => {
		vi.useFakeTimers({ now: 1_000_000 });
		const { host } = await setUp();
		screen.getByLabelText("First").focus();
		fireEvent.keyDown(document.activeElement!, KEY);
		fireEvent.keyDown(document.activeElement!, { ...KEY, repeat: true });
		vi.advanceTimersByTime(900);
		fireEvent.keyUp(document.activeElement!, { key: "Meta", code: "MetaLeft" });
		await settle();
		expect(button("Finishing")).toBeTruthy();
		expect(host.finish).toHaveBeenCalled();
	});

	it("does nothing outside a box, and Escape cancels from anywhere", async () => {
		const { host } = await setUp();
		screen.getByLabelText("Elsewhere").focus();
		fireEvent.keyDown(document.activeElement!, KEY);
		expect(host.start).not.toHaveBeenCalled();
		fireEvent.click(button("Dictate"), { detail: 0 });
		await settle();
		const passed = fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		expect(passed).toBe(false);
		expect(host.cancel).toHaveBeenCalledOnce();
		expect(button("Dictate")).toBeTruthy();
		// With no recording on, Escape is the box's own again.
		expect(fireEvent.keyDown(document.activeElement!, { key: "Escape" })).toBe(true);
	});
});

describe("a plain box", () => {
	it("shows the words along its foot and puts the final text at the caret", async () => {
		const fake = fakeHost();
		host.current = fake;
		await renderSpeech(
			<PlainBox names={() => ["src/seek-bar.tsx"]}>
				<textarea aria-label="Message" defaultValue="Fix " />
			</PlainBox>
		);
		const box = screen.getByLabelText<HTMLTextAreaElement>("Message");
		box.setSelectionRange(4, 4);
		fireEvent.click(button("Dictate"), { detail: 0 });
		await settle();
		expect(fake.start.mock.calls[0]?.[0]).toContain("seek-bar.tsx");
		fake.tell({ kind: "text", settled: "", live: "the bar" });
		expect(screen.getByText("the bar")).toBeTruthy();
		expect(box.value).toBe("Fix ");
		fake.tell({ kind: "done", text: "The seek bar." });
		expect(box.value).toBe("Fix the seek bar.");
		expect(screen.queryByText("the bar")).toBeNull();
	});

	it("ends the recording with the first Enter and sends with the next", async () => {
		const fake = fakeHost();
		host.current = fake;
		const onSend = vi.fn();
		await renderSpeech(
			<PlainBox>
				<textarea aria-label="Message" onKeyDown={(e) => e.key === "Enter" && onSend()} />
			</PlainBox>
		);
		const box = screen.getByLabelText<HTMLTextAreaElement>("Message");
		fireEvent.click(button("Dictate"), { detail: 0 });
		await settle();
		expect(fireEvent.keyDown(box, { key: "Enter", metaKey: true })).toBe(false);
		expect(fake.finish).toHaveBeenCalledOnce();
		expect(onSend).not.toHaveBeenCalled();
		fake.tell({ kind: "done", text: "Looks good." });
		expect(box.value).toBe("Looks good.");
		fireEvent.keyDown(box, { key: "Enter", metaKey: true });
		expect(onSend).toHaveBeenCalledOnce();
	});
});

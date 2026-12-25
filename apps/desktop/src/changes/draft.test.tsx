// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { browserNative, ComposerNativeProvider, type SuggestionModel } from "@/composer/native";
import { mockSource } from "@/data/mock-source";
import type { ModelState } from "@maxhq/shared/bindings";
import { OPENROUTER_AGENT } from "@maxhq/shared/data/mock-local-models";
import { SIGNED_IN } from "@maxhq/shared/data/mock-pulls";
import type { DataSource } from "@maxhq/shared/data/source";
import { NOW } from "@maxhq/shared/test/build";

import { ChangesPaneFor } from "./changes-pane";

// jsdom can't draw a terminal.
vi.mock("@/terminal/term-view-xterm", async () => {
	const { fakeView } = await import("@/test/fake-term-view");
	return {
		FONT_SIZE: 12,
		LINE_HEIGHT: 1.25,
		monoFamily: () => "monospace",
		keyForApp: () => false,
		xtermView: fakeView,
	};
});

const DRAFT = "Keep the usage meter's answer";

/** The Changes pane of an agent, with an account that writes `texts` in turn. */
const show = (texts: readonly string[] = [DRAFT], state: ModelState | null = null) => {
	const sample = mockSource({ now: () => NOW, tick: false, scenario: SIGNED_IN.id });
	const left = [...texts];
	const writeDraft = vi.fn<DataSource["writeDraft"]>(async () => left.shift() ?? "");
	const sessionRun = vi.fn<DataSource["sessionRun"]>(sample.sessionRun);
	const openTerminal = vi.fn<DataSource["openTerminal"]>(sample.openTerminal);
	const model: SuggestionModel = {
		supported: async () => true,
		state: vi.fn(async () => state ?? "none"),
		openSettings: async () => {},
		run: () => ({ answer: Promise.resolve(null), stop: () => {} }),
		draft: vi.fn(() => ({ answer: Promise.resolve("feat: keep the answer"), stop: () => {} })),
	};
	render(
		<ComposerNativeProvider
			value={state === null ? browserNative : { ...browserNative, model }}
		>
			<ServicesProvider source={{ ...sample, writeDraft, sessionRun, openTerminal }}>
				<ChangesPaneFor agent={OPENROUTER_AGENT} shown />
			</ServicesProvider>
		</ComposerNativeProvider>
	);
	return { writeDraft, model, sessionRun, openTerminal };
};

const openCommit = async (typed = "") => {
	fireEvent.click(await screen.findByRole("button", { name: "Commit" }));
	const field = await screen.findByRole("textbox", { name: "Commit message" });
	if (typed !== "") fireEvent.change(field, { target: { value: typed } });
	return field;
};
const click = async (name: string | RegExp) =>
	fireEvent.click(await screen.findByRole("button", { name }));
const question = () => screen.findByRole("group", { name: "Who should write drafts?" });

beforeEach(() => {
	vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
});
afterEach(() => {
	localStorage.clear();
	vi.restoreAllMocks();
});

describe("Draft in the commit form", () => {
	it("asks once who should write, then writes at the first click", async () => {
		const { writeDraft } = show([DRAFT, "Another"]);
		const field = await openCommit();
		await click("Draft");
		const asked = await question();
		expect(writeDraft).not.toHaveBeenCalled();
		fireEvent.click(within(asked).getByRole("button", { name: /The agent's own account/ }));
		await waitFor(() => expect(field).toHaveValue(DRAFT));
		expect(screen.queryByRole("group", { name: "Who should write drafts?" })).toBeNull();
		await click("Try again");
		await waitFor(() => expect(field).toHaveValue("Another"));
		expect(writeDraft.mock.calls[1]![1].text).toContain(DRAFT);
		expect(localStorage.getItem("maxhq.draft-by")).toBe("agent");
	});

	it("brings back what you typed with Undo and with the undo key", async () => {
		localStorage.setItem("maxhq.draft-by", "agent");
		show([DRAFT, DRAFT]);
		const field = await openCommit("fix the me");
		await click("Draft");
		await waitFor(() => expect(field).toHaveValue(DRAFT));
		await click("Undo");
		expect(field).toHaveValue("fix the me");
		expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
		await click("Draft");
		await waitFor(() => expect(field).toHaveValue(DRAFT));
		fireEvent.keyDown(field, { key: "z", metaKey: true });
		expect(field).toHaveValue("fix the me");
	});

	it("lets you change the draft, and leaves the undo key to the field then", async () => {
		localStorage.setItem("maxhq.draft-by", "agent");
		show();
		const field = await openCommit("mine");
		await click("Draft");
		await waitFor(() => expect(field).toHaveValue(DRAFT));
		fireEvent.change(field, { target: { value: `${DRAFT}, always` } });
		expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
		fireEvent.keyDown(field, { key: "z", metaKey: true });
		expect(field).toHaveValue(`${DRAFT}, always`);
	});

	it("stops when you type, and what comes after that is dropped", async () => {
		localStorage.setItem("maxhq.draft-by", "agent");
		const { writeDraft } = show();
		let land!: (text: string) => void;
		writeDraft.mockImplementation(() => new Promise((done) => (land = done)));
		const field = await openCommit();
		await click("Draft");
		await waitFor(() => expect(writeDraft).toHaveBeenCalled());
		expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
		fireEvent.change(field, { target: { value: "my own words" } });
		await act(async () => land(DRAFT));
		expect(field).toHaveValue("my own words");
	});

	it("commits nothing you haven't had time to read", async () => {
		localStorage.setItem("maxhq.draft-by", "agent");
		const { sessionRun, openTerminal } = show();
		const ran = () => sessionRun.mock.calls.length + openTerminal.mock.calls.length;
		const field = await openCommit("mine");
		await click("Draft");
		await waitFor(() => expect(field).toHaveValue(DRAFT));
		fireEvent.keyDown(field, { key: "Enter", metaKey: true });
		await act(async () => {});
		expect(ran()).toBe(0);
		await act(() => new Promise((done) => setTimeout(done, 750)));
		fireEvent.keyDown(field, { key: "Enter", metaKey: true });
		await waitFor(() => expect(ran()).toBe(1));
	});

	it("keeps your words and says why when it fails, with another writer to pick", async () => {
		localStorage.setItem("maxhq.draft-by", "agent");
		const { writeDraft } = show();
		writeDraft.mockRejectedValue(new Error("The model server says: Out of credits"));
		const field = await openCommit("mine");
		await click("Draft");
		expect(await screen.findByText(/Out of credits/)).toBeInTheDocument();
		expect(field).toHaveValue("mine");
		await click("Pick another writer");
		expect(await question()).toBeInTheDocument();
	});

	it("recommends the Mac's own model, and loads it only once you click Draft", async () => {
		const { model } = show([], "ready");
		await openCommit();
		expect(model.state).not.toHaveBeenCalled();
		await click("Draft");
		const [first] = within(await question()).getAllByRole("button", { name: /model|account/i });
		expect(first).toHaveTextContent("The model in macOS · Recommended");
	});

	it("says what the Mac's model needs when it can't run", async () => {
		localStorage.setItem("maxhq.draft-by", "computer");
		const { model } = show([], "off");
		await openCommit();
		await click("Draft");
		const asked = await question();
		expect(within(asked).getAllByText(/Turn it on in System Settings/)[0]).toBeInTheDocument();
		expect(within(asked).getByRole("button", { name: /The model in macOS/ })).toBeDisabled();
		expect(model.draft).not.toHaveBeenCalled();
	});
});

// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

import { RECENT_KEY } from "./recent";

const RECENT = ["agent-m1-lead", "agent-release", "agent-cursor-seek"];

const start = async () => {
	localStorage.setItem(RECENT_KEY, JSON.stringify(RECENT.slice(1)));
	const ui = createUiStore();
	render(
		<FixedNow value={NOW}>
			<App source={mockSource({ now: () => NOW, tick: false })} ui={ui} />
		</FixedNow>
	);
	await screen.findByRole("option", { name: /Release checklist/ });
	act(() => ui.getState().selectAgent("agent-m1-lead", false));
	return ui;
};

const tab = (over: KeyboardEventInit = {}) =>
	act(() => {
		fireEvent.keyDown(document.body, { key: "Tab", code: "Tab", ctrlKey: true, ...over });
	});
const letGo = () =>
	act(() => {
		fireEvent.keyUp(document.body, { key: "Control", code: "ControlLeft" });
	});
const list = () => screen.queryByRole("listbox", { name: "Opened last" });
const picked = () =>
	within(list()!)
		.getAllByRole("option")
		.find((row) => row.getAttribute("aria-selected") === "true")?.textContent;

beforeEach(() => {
	vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"
	);
});

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
});

describe("Control and Tab", () => {
	it("goes to the agent you were on before with a quick press, and shows no list", async () => {
		const ui = await start();
		tab();
		expect(list()).toBeNull();
		letGo();
		expect(ui.getState().selectedAgent).toBe("agent-release");
	});

	it("goes further back while you hold on, back with Shift, and opens the one you let go on", async () => {
		const ui = await start();
		tab();
		tab();
		expect(picked()).toMatch(/Seek bar thumbnails/);
		tab({ shiftKey: true });
		expect(picked()).toMatch(/Release checklist/);
		tab();
		letGo();
		expect(list()).toBeNull();
		expect(ui.getState().selectedAgent).toBe("agent-cursor-seek");
	});

	it("stays where you are on Escape, and when another app comes up", async () => {
		const ui = await start();
		for (const end of [
			() => fireEvent.keyDown(document.body, { key: "Escape", ctrlKey: true }),
			() => fireEvent.blur(window),
		]) {
			tab();
			tab();
			expect(list()).not.toBeNull();
			act(() => void end());
			expect(list()).toBeNull();
			letGo();
			expect(ui.getState().selectedAgent).toBe("agent-m1-lead");
		}
	});
});

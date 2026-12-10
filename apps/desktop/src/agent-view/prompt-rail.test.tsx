// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PromptRail, type PromptSteps } from "./prompt-rail";

afterEach(cleanup);

const steps = (): PromptSteps => ({
	prompts: [
		{ id: "p0", row: 0 },
		{ id: "p20", row: 20 },
		{ id: "p40", row: 40 },
	],
	total: 3,
	shown: true,
	place: {
		at: 1,
		earlier: { kind: "prompt", index: 0 },
		later: { kind: "prompt", index: 2 },
	},
	ticks: [0, 0.5, 1],
	step: vi.fn(),
	go: vi.fn(),
	previewAt: (index) => `Prompt ${index + 1}`,
	previewOf: (delta) => (delta < 0 ? "Prompt 1" : "Prompt 3"),
	refresh: vi.fn(),
});

// jsdom lays nothing out and has no styles, so this reads pointer-events from
// the classes the way the page's styles apply them: the nearest element from
// here up to the rail that sets it decides, and it's on when none does.
const takesPointer = (element: Element, rail: Element): boolean => {
	for (let at: Element | null = element; at; at = at.parentElement) {
		if (at.classList.contains("pointer-events-none")) return false;
		if (at.classList.contains("pointer-events-auto")) return true;
		if (at === rail) break;
	}
	return true;
};

describe("prompt rail", () => {
	// The rail stands over the list's right edge, where a narrow pane's text
	// runs. Anything of it but its buttons left taking the pointer keeps a
	// drag there from selecting the text under it.
	it("takes the pointer only on its buttons", () => {
		render(<PromptRail steps={steps()} />);
		const rail = screen.getByRole("navigation", { name: "Your prompts" });
		const buttons = within(rail).getAllByRole("button");
		expect(buttons).toHaveLength(5);
		// With a hint showing, so it's among what's checked.
		fireEvent.pointerEnter(buttons[0]!);
		expect(within(rail).getByRole("tooltip")).toBeInTheDocument();

		for (const button of buttons) expect(takesPointer(button, rail)).toBe(true);
		for (const element of [rail, ...rail.querySelectorAll("*")]) {
			if (element.closest("button")) continue;
			expect(takesPointer(element, rail)).toBe(false);
		}
	});
});

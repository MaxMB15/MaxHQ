// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	isSelectionRectVisible,
	observeSelectionActions,
	SELECTION_MULTI_CLICK_INTERVAL_MS,
	selectionActionAnchor,
} from "./selection-actions";

describe("selectionActionAnchor", () => {
	const first = { left: 100, top: 100, right: 500, bottom: 116 };
	const second = { left: 100, top: 122, right: 300, bottom: 138 };
	// The box a paragraph picked whole adds, around both its lines.
	const paragraph = { left: 100, top: 97, right: 520, bottom: 141 };

	it("is the line the pointer let go on, at the pointer", () => {
		expect(selectionActionAnchor([first, second], { x: 250, y: 110 })).toEqual({
			x: 250,
			top: 100,
			bottom: 116,
		});
	});

	it("is the nearest line when the pointer let go just off the text", () => {
		expect(selectionActionAnchor([first, second], { x: 250, y: 120 })?.top).toBe(122);
		expect(selectionActionAnchor([first, second], { x: 507, y: 110 })?.x).toBe(507);
	});

	it("is a line and not the paragraph around it", () => {
		const boxes = [paragraph, first, second];
		expect(selectionActionAnchor(boxes, { x: 250, y: 110 })?.bottom).toBe(116);
	});

	it("is the end of the last line without a pointer on the text", () => {
		const end = { x: 300, top: 122, bottom: 138 };
		expect(selectionActionAnchor([paragraph, first, second], null)).toEqual(end);
		expect(selectionActionAnchor([first, second], { x: 250, y: 300 })).toEqual(end);
	});

	it("is nothing when nothing is picked", () => {
		expect(selectionActionAnchor([], { x: 250, y: 110 })).toBeNull();
	});
});

describe("isSelectionRectVisible", () => {
	const rect = { left: 10, top: 10, right: 50, bottom: 30 };

	it("shows inside every clip", () => {
		expect(isSelectionRectVisible(rect, [{ left: 0, top: 0, right: 100, bottom: 100 }])).toBe(
			true
		);
	});

	it("hides when any clip cuts it off", () => {
		expect(
			isSelectionRectVisible(rect, [
				{ left: 0, top: 0, right: 100, bottom: 100 },
				{ left: 0, top: 40, right: 100, bottom: 100 },
			])
		).toBe(false);
		// Only touching an edge shows nothing.
		expect(isSelectionRectVisible(rect, [{ left: 50, top: 0, right: 100, bottom: 100 }])).toBe(
			false
		);
	});
});

describe("observeSelectionActions", () => {
	let element: HTMLElement;
	let action: HTMLButtonElement;

	beforeEach(() => {
		vi.useFakeTimers({
			toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
		});
		element = document.createElement("div");
		element.innerHTML = "<p>Some text to pick</p>";
		action = document.createElement("button");
		document.body.append(element, action);
	});

	afterEach(() => {
		vi.useRealTimers();
		document.body.innerHTML = "";
	});

	const watch = () => {
		const onSelection = vi.fn();
		const onDismiss = vi.fn();
		const actions = observeSelectionActions({
			element,
			getActionElement: () => action,
			onSelection,
			onDismiss,
		});
		return { actions, onSelection, onDismiss };
	};

	const pick = (detail = 1) => {
		const text = element.querySelector("p")!;
		text.dispatchEvent(
			new PointerEvent("pointerdown", { bubbles: true, isPrimary: true, button: 0 })
		);
		window.dispatchEvent(
			new MouseEvent("mouseup", { button: 0, clientX: 40, clientY: 12, detail })
		);
	};

	it("offers the actions where a pick let go, once it settles", () => {
		const { actions, onSelection } = watch();
		pick();
		expect(actions.pending).toBe(true);
		vi.advanceTimersByTime(20);
		expect(onSelection).toHaveBeenCalledWith({ x: 40, y: 12 });
		actions.dispose();
	});

	it("waits out a double click", () => {
		const { actions, onSelection } = watch();
		pick(2);
		vi.advanceTimersByTime(SELECTION_MULTI_CLICK_INTERVAL_MS - 1);
		expect(onSelection).not.toHaveBeenCalled();
		vi.advanceTimersByTime(20);
		expect(onSelection).toHaveBeenCalledTimes(1);
		actions.dispose();
	});

	it("puts the actions away when the selection is dragged", () => {
		const { actions, onSelection, onDismiss } = watch();
		pick();
		element.querySelector("p")!.dispatchEvent(new Event("dragstart", { bubbles: true }));
		expect(onDismiss).toHaveBeenCalledWith("interaction");
		vi.advanceTimersByTime(20);
		expect(onSelection).not.toHaveBeenCalled();
		actions.dispose();
	});

	it("offers nothing for the word a right click picks", () => {
		const { actions, onSelection, onDismiss } = watch();
		const text = element.querySelector("p")!;
		const mouse = { bubbles: true, button: 2 };
		text.dispatchEvent(new PointerEvent("pointerdown", { ...mouse, isPrimary: true }));
		text.dispatchEvent(new MouseEvent("contextmenu", mouse));
		actions.selectionChanged();
		window.dispatchEvent(new MouseEvent("mouseup", mouse));
		vi.advanceTimersByTime(SELECTION_MULTI_CLICK_INTERVAL_MS);
		expect(onDismiss).toHaveBeenCalledWith("interaction");
		expect(onSelection).not.toHaveBeenCalled();
		actions.dispose();
	});

	it("offers nothing for a Control-click, which opens the menu on a Mac", () => {
		const { actions, onSelection } = watch();
		const text = element.querySelector("p")!;
		text.dispatchEvent(
			new PointerEvent("pointerdown", { bubbles: true, isPrimary: true, button: 0 })
		);
		text.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, ctrlKey: true }));
		actions.selectionChanged();
		window.dispatchEvent(new MouseEvent("mouseup", { button: 0, ctrlKey: true }));
		vi.advanceTimersByTime(SELECTION_MULTI_CLICK_INTERVAL_MS);
		expect(onSelection).not.toHaveBeenCalled();
		actions.dispose();
	});

	it("puts the actions away on Escape", () => {
		const { actions, onDismiss } = watch();
		pick();
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		expect(onDismiss).toHaveBeenCalledWith("cancel");
		expect(actions.pending).toBe(false);
		actions.dispose();
	});
});

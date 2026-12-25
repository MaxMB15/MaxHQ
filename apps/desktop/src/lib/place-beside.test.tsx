// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { overlap, type Place, placeBeside, usePlaceBeside } from "./place-beside";

// A pane with another one to its right, and a button in it.
const bounds = { left: 300, top: 100, right: 700, bottom: 500 };
const size = { width: 110, height: 28 };
const at = (x: number, top: number, within = bounds): Place => ({
	anchor: { x, top, bottom: top + 16 },
	bounds: within,
	gap: 4,
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("placeBeside", () => {
	it("goes under the line, from the point on", () => {
		expect(placeBeside(at(400, 200), size)).toEqual({ left: 400, top: 220 });
	});

	it("moves left at the right edge and stays whole inside the pane", () => {
		for (const x of [600, 690, 700, 900])
			expect(placeBeside(at(x, 200), size)).toEqual({ left: 582, top: 220 });
	});

	it("keeps clear of the left edge", () => {
		for (const x of [100, 300, 307])
			expect(placeBeside(at(x, 200), size)).toEqual({ left: 308, top: 220 });
	});

	it("goes over the line where there's no room under it", () => {
		// The last line it fits under, and one pixel further.
		expect(placeBeside(at(400, 444), size).top).toBe(464);
		expect(placeBeside(at(400, 445), size).top).toBe(413);
	});

	it("stays under a line at the top edge", () => {
		expect(placeBeside(at(400, 90), size).top).toBe(110);
	});

	it("stays inside for a line scrolled out of the pane", () => {
		expect(placeBeside(at(400, -500), size).top).toBe(108);
		expect(placeBeside(at(400, 2000), size).top).toBe(464);
	});

	it("stays inside a pane too low for either side", () => {
		const low = { ...bounds, bottom: 160 };
		expect(placeBeside(at(400, 120, low), size).top).toBe(124);
	});

	it("starts at the start of a pane too narrow for it", () => {
		const narrow = { ...bounds, right: 380 };
		expect(placeBeside(at(360, 200, narrow), size).left).toBe(308);
	});
});

describe("overlap", () => {
	it("is what every box shares", () => {
		const other = { left: 0, top: 200, right: 500, bottom: 900 };
		expect(overlap(bounds, [other])).toEqual({ left: 300, top: 200, right: 500, bottom: 500 });
	});

	it("ends before it starts when they share nothing", () => {
		const { left, right } = overlap(bounds, [{ left: 800, top: 0, right: 900, bottom: 900 }]);
		expect(right).toBeLessThan(left);
	});
});

describe("usePlaceBeside", () => {
	const Floating = ({ place }: { place: Place }) => {
		const ref = useRef<HTMLButtonElement>(null);
		usePlaceBeside(ref, place);
		return (
			<button ref={ref} type="button">
				Add
			</button>
		);
	};
	const button = () => screen.getByRole("button");

	it("gives the box its label's width, at most the pane's, before it measures", () => {
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
			this: HTMLElement
		) {
			// Without a width of its own it would shrink to the room beside it.
			return new DOMRect(0, 0, this.style.width === "max-content" ? 110 : 40, 28);
		});
		render(<Floating place={at(690, 200)} />);
		expect(button().style).toMatchObject({
			width: "max-content",
			maxWidth: "384px",
			left: "582px",
			top: "220px",
		});
	});

	it("counts from the box an absolute element is placed in", () => {
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
			new DOMRect(300, 100, 110, 28)
		);
		vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
		render(<Floating place={at(400, 200)} />);
		expect(button().style).toMatchObject({ left: "100px", top: "120px" });
	});
});

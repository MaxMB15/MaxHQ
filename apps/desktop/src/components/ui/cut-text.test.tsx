// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CutText, CutTextHost } from "./cut-text";

// jsdom lays nothing out, so a test says how much room a text has.
const cutTo = (el: Element, room: number, needs: number) => {
	Object.defineProperty(el, "clientWidth", { configurable: true, value: room });
	Object.defineProperty(el, "scrollWidth", { configurable: true, value: needs });
};

const NAME = "Release checklist with every step the signing jobs need";

const rest = () => act(() => vi.advanceTimersByTime(500));

const shown = () => document.querySelector("[data-side]")?.textContent ?? null;

describe("CutText", () => {
	it("reads as the whole text, whichever end it keeps", () => {
		const path = "apps/desktop/src/usage/popover.tsx";
		const { container } = render(
			<>
				<CutText text={NAME} />
				<CutText text="feature/usage-cache" keep="end" />
				<CutText text={path} keep="name" />
				<CutText text="README.md" keep="name" />
			</>
		);
		expect([...container.children].map((el) => el.textContent)).toEqual([
			NAME,
			"feature/usage-cache",
			path,
			"README.md",
		]);
	});

	it("gives a path's folders up before its file's name", () => {
		render(<CutText text="apps/desktop/src/usage/popover.tsx" keep="name" />);
		expect(screen.getByText("popover.tsx").className).toContain("shrink-0");
		expect(screen.getByText("apps/desktop/src/usage/").className).not.toContain("shrink-0");
	});
});

describe("CutTextHost", () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it("shows a cut text whole once the pointer rests on it, and hides it as it leaves", () => {
		render(
			<>
				<CutText text={NAME} />
				<p>Beside it</p>
				<CutTextHost />
			</>
		);
		cutTo(screen.getByText(NAME), 80, 300);
		fireEvent.pointerOver(screen.getByText(NAME));
		expect(shown()).toBeNull();
		rest();
		expect(shown()).toBe(NAME);
		fireEvent.pointerOver(screen.getByText("Beside it"));
		rest();
		expect(document.querySelector("[data-side][data-open]")).toBeNull();
	});

	it("leaves a text that shows whole alone, unless there's more to it", () => {
		render(
			<>
				<CutText text={NAME} />
				<CutText text="popover.tsx" whole="apps/desktop/src/usage/popover.tsx" />
				<CutTextHost />
			</>
		);
		fireEvent.pointerOver(screen.getByText(NAME));
		rest();
		expect(shown()).toBeNull();
		fireEvent.pointerOver(screen.getByText("popover.tsx"));
		rest();
		expect(shown()).toBe("apps/desktop/src/usage/popover.tsx");
	});

	it("tells of any other text that's cut, unless a title already does", () => {
		render(
			<>
				<p className="truncate">{NAME}</p>
				<p title="More on it">
					<span className="truncate">Titled</span>
				</p>
				<CutTextHost />
			</>
		);
		cutTo(screen.getByText(NAME), 80, 300);
		cutTo(screen.getByText("Titled"), 10, 60);
		fireEvent.pointerOver(screen.getByText("Titled"));
		rest();
		expect(shown()).toBeNull();
		fireEvent.pointerOver(screen.getByText(NAME));
		rest();
		expect(shown()).toBe(NAME);
	});

	it("tells of the lines a clamped text leaves out", () => {
		render(
			<>
				<p className="line-clamp-2">{NAME}</p>
				<CutTextHost />
			</>
		);
		const text = screen.getByText(NAME);
		Object.defineProperty(text, "clientHeight", { value: 30 });
		Object.defineProperty(text, "scrollHeight", { value: 60 });
		fireEvent.pointerOver(text);
		rest();
		expect(shown()).toBe(NAME);
	});

	it("shows the cut text in what the keyboard focuses", () => {
		render(
			<>
				<button type="button">
					<CutText text={NAME} />
				</button>
				<CutTextHost />
			</>
		);
		cutTo(screen.getByText(NAME), 80, 300);
		const button = screen.getByRole("button");
		vi.spyOn(button, "matches").mockImplementation((asked) => asked === ":focus-visible");
		act(() => button.focus());
		rest();
		expect(shown()).toBe(NAME);
	});
});

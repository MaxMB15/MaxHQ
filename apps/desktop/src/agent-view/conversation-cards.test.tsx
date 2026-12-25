// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";

import { FLOATING_CARDS_KEY } from "./cards-pref";
import { ConversationCards, useCovered, useJumpPlace, useWaitingCard } from "./conversation-cards";

// jsdom lays nothing out: a card says how tall it is, a box around cards is as
// tall as they are, and the conversation has a height of its own.
let room = 600;

const heightOf = (element: Element): number => {
	if (element.hasAttribute("data-cards")) return room;
	const own = element.getAttribute("data-tall");
	if (own !== null) return Number(own);
	// What's folded takes no room, and measures all the same.
	return [...element.children].reduce(
		(sum, child) => (child.classList.contains("absolute") ? sum : sum + heightOf(child)),
		element.matches("button") ? 30 : 0
	);
};

const watching = new Set<() => void>();

class FakeResizeObserver {
	private readonly notify: () => void;
	constructor(callback: ResizeObserverCallback) {
		this.notify = () => callback([], this as unknown as ResizeObserver);
	}
	observe() {
		watching.add(this.notify);
	}
	unobserve() {}
	disconnect() {
		watching.delete(this.notify);
	}
}

// Tells whether what's watched shows in the conversation, when the test says so.
let shows: (inView: boolean) => void = () => {};

class FakeIntersectionObserver {
	private readonly targets: Element[] = [];
	constructor(callback: IntersectionObserverCallback) {
		shows = (isIntersecting) =>
			act(() =>
				callback(
					this.targets.map(
						(target) => ({ target, isIntersecting }) as IntersectionObserverEntry
					),
					this as unknown as IntersectionObserver
				)
			);
	}
	observe(target: Element) {
		this.targets.push(target);
	}
	disconnect() {
		shows = () => {};
	}
}

const resized = () => act(() => watching.forEach((notify) => notify()));

beforeAll(() => {
	vi.stubGlobal("ResizeObserver", FakeResizeObserver);
	vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
		this: HTMLElement
	) {
		return heightOf(this);
	});
	vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() =>
		room > 0 ? 800 : 0
	);
	Element.prototype.scrollBy = function (this: Element, ...[, by]: unknown[]) {
		this.scrollTop += Number(by);
	};
});

afterAll(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	Reflect.deleteProperty(Element.prototype, "scrollBy");
});

afterEach(() => {
	room = 600;
	watching.clear();
	localStorage.clear();
});

const Card = ({ name, tall = 60 }: { name: string; tall?: number }) => (
	<div data-tall={tall}>
		<section data-card={name} aria-label={name} />
	</div>
);

const Conversation = () => {
	const { top, bottom } = useCovered();
	const jump = useJumpPlace();
	return (
		<>
			<output>{`${top} and ${bottom}`}</output>
			<div ref={useWaitingCard()} />
			{jump && createPortal(<a href="#end">Latest</a>, jump)}
		</>
	);
};

type Shown = Partial<
	Pick<Parameters<typeof ConversationCards>[0], "top" | "stays" | "asks" | "folds">
>;

const show = (cards: Shown, scroller: HTMLElement | null = null) => {
	const source = mockSource({ tick: false });
	const tree = (shown: Shown) => (
		<ServicesProvider source={source}>
			<ConversationCards scroller={scroller} {...shown}>
				<Conversation />
			</ConversationCards>
		</ServicesProvider>
	);
	const { rerender } = render(tree(cards));
	return (next: Shown) => rerender(tree(next));
};

const covered = () => screen.getByRole("status").textContent;

describe("cards over the conversation", () => {
	it("says how far they reach, as they come, grow and go", () => {
		const change = show({
			top: <Card name="Ports" tall={70} />,
			folds: <Card name="Stopped" />,
		});
		expect(covered()).toBe("70 and 60");

		change({ folds: <Card name="Stopped" tall={90} /> });
		resized();
		expect(covered()).toBe("0 and 90");

		change({});
		resized();
		expect(covered()).toBe("0 and 0");
	});

	it("keeps what it knew while its pane is out of sight", () => {
		show({ folds: <Card name="Stopped" /> });
		room = 0;
		resized();
		expect(covered()).toBe("0 and 60");
	});

	it("covers nothing in strips of their own", () => {
		localStorage.setItem(FLOATING_CARDS_KEY, "off");
		show({ top: <Card name="Ports" />, folds: <Card name="Stopped" tall={400} /> });
		expect(covered()).toBe("0 and 0");
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("folds the ones that can wait past a third of the conversation, and none that asks", () => {
		show({
			asks: <Card name="Too much memory" />,
			folds: (
				<>
					<Card name="Clone failed" />
					<Card name="Agent stopped" tall={90} />
				</>
			),
		});
		// 210 of 600 is past a third.
		const line = screen.getByRole("button", { name: "2 Clone failed · Agent stopped" });
		expect(line).toHaveAttribute("aria-expanded", "false");
		expect(covered()).toBe("0 and 90");
		const folded = screen.getByLabelText("Clone failed").closest(".invisible");
		expect(folded).toContainElement(screen.getByLabelText("Agent stopped"));
		expect(line.getAttribute("aria-controls")).toContain(folded!.id);
		expect(screen.getByLabelText("Too much memory").closest(".invisible")).toBeNull();

		fireEvent.click(line);
		expect(screen.getByRole("button", { name: "2 Hide" })).toHaveAttribute(
			"aria-expanded",
			"true"
		);
		expect(folded).not.toHaveClass("invisible");
		expect(covered()).toBe("0 and 240");
	});

	it("folds the ones that ask too where they'd take more than half", () => {
		show({
			stays: <Card name="May it move?" tall={50} />,
			asks: <Card name="Too much memory" tall={260} />,
			folds: <Card name="Clone failed" />,
		});
		expect(
			screen.getByRole("button", { name: "2 Too much memory · Clone failed" })
		).toBeInTheDocument();
		expect(covered()).toBe("0 and 80");
	});

	it("folds all but a question of their own while something that waits on you shows", () => {
		show(
			{
				top: <Card name="Port 5173" tall={70} />,
				stays: <Card name="May it move?" tall={50} />,
				asks: <Card name="Too much memory" />,
			},
			document.createElement("div")
		);
		expect(covered()).toBe("70 and 110");

		shows(true);
		expect(covered()).toBe("30 and 80");
		expect(screen.getByRole("button", { name: "Port 5173" })).toBeInTheDocument();
		const line = screen.getByRole("button", { name: "Too much memory" });
		expect(screen.getByLabelText("May it move?").closest(".invisible")).toBeNull();

		// You can still open them, until what waits is out of sight and back.
		fireEvent.click(line);
		expect(covered()).toBe("30 and 140");
		shows(false);
		expect(covered()).toBe("70 and 110");
		shows(true);
		expect(covered()).toBe("30 and 80");
	});

	it("puts Jump to latest on the cards' top edge, or beside the line they fold into", () => {
		const change = show(
			{ asks: <Card name="Too much memory" /> },
			document.createElement("div")
		);
		expect(screen.getByText("Latest").parentElement).toHaveClass("absolute");

		shows(true);
		const line = screen.getByRole("button", { name: "Too much memory" });
		expect(screen.getByText("Latest").parentElement).toBe(line.nextElementSibling);

		change({});
		resized();
		expect(screen.queryByText("Latest")).toBeNull();
	});

	it("shows them again once the pane has room", () => {
		room = 300;
		show({
			folds: (
				<>
					<Card name="Clone failed" />
					<Card name="Agent stopped" />
				</>
			),
		});
		expect(screen.getByRole("button")).toBeInTheDocument();
		room = 600;
		resized();
		expect(screen.queryByRole("button")).toBeNull();
		expect(covered()).toBe("0 and 120");
	});

	it("scrolls the conversation on a wheel over a card, but not over a list that scrolls", () => {
		const scroller = document.createElement("div");
		const heard = vi.fn();
		scroller.addEventListener("wheel", heard);
		show(
			{
				folds: (
					<>
						<Card name="Agent stopped" />
						<ul style={{ overflowY: "auto" }} />
					</>
				),
			},
			scroller
		);
		fireEvent.wheel(screen.getByRole("region", { name: "Agent stopped" }), { deltaY: 40 });
		expect(scroller.scrollTop).toBe(40);
		expect(heard).toHaveBeenCalledOnce();

		const list = screen.getByRole("list");
		Object.defineProperty(list, "scrollHeight", { value: 100 });
		fireEvent.wheel(list, { deltaY: 40 });
		expect(scroller.scrollTop).toBe(40);
	});
});
